import { afterEach, describe, expect, it, vi } from "vitest";
import { ControlGrants, APP_TURN_INACTIVE } from "./control-grants";
import { startControlServer } from "./control-server";
import { request } from "./control-client.testkit";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.useRealTimers();
});

describe("engine control wire protocol", () => {
  async function setup() {
    let active = true;
    const grants = new ControlGrants((id, namespace) =>
      namespace === "control" ? id === "lead" : active,
    );
    const lead = grants.prepare("lead", true);
    const worker = grants.prepare("worker", false);
    const server = await startControlServer(grants, async (call) => ({
      sessionId: call.sessionId, action: call.action, input: call.input,
    }));
    cleanups.push(() => server.close());
    const base = { token: lead.control, namespace: "control", action: "list", input: {}, requestId: "one" };
    return { server, base, worker, lead, deactivate: () => { active = false; } };
  }

  it("resolves the namespace and token and returns one result line", async () => {
    const { server, base } = await setup();
    expect(await request(server.endpoint, base)).toEqual({
      ok: true, result: { sessionId: "lead", action: "list", input: {} },
    });
  });

  it.each([
    ["bad JSON", "{\n", "Invalid control request"],
    ["oversize", "x".repeat(262_145), "Request exceeds 256 KiB"],
  ])("rejects %s like the app server", async (_name, raw, error) => {
    const { server } = await setup();
    expect(await request(server.endpoint, raw, true)).toEqual({ ok: false, error });
  });

  it.each([
    [{ requestId: "" }, "Invalid input or request ID"],
    [{ input: [] }, "Invalid input or request ID"],
    [{ namespace: "wat" }, "Unknown control namespace"],
    [{ token: "wrong" }, "Connection revoked or unauthorized"],
  ])("rejects invalid fields %j", async (change, error) => {
    const { server, base } = await setup();
    expect(await request(server.endpoint, { ...base, ...change })).toEqual({ ok: false, error });
  });

  it("never authorizes workers for control and expires app access after settlement", async () => {
    const { server, base, worker, lead, deactivate } = await setup();
    expect(worker.control).toBeUndefined();
    expect(await request(server.endpoint, { ...base, token: worker.app })).toMatchObject({ error: "Connection revoked or unauthorized" });
    deactivate();
    expect(await request(server.endpoint, { ...base, namespace: "app", token: lead.app })).toEqual({
      ok: false, error: APP_TURN_INACTIVE, retryable: false,
    });
  });

  it("bounds simultaneous handlers and rejects connections beyond eight readers and 24 queued", async () => {
    const grants = new ControlGrants(() => true);
    const token = grants.prepare("lead", true).control;
    let active = 0;
    let peak = 0;
    let hold = true;
    const release: (() => void)[] = [];
    const server = await startControlServer(grants, async () => {
      active++;
      peak = Math.max(peak, active);
      if (hold) {
        await new Promise<void>((resolve) => release.push(resolve));
      }
      active--;
      return "done";
    });
    cleanups.push(() => server.close());
    const received: any[] = [];
    const calls = Array.from({ length: 33 }, (_, i) => request(server.endpoint, {
      token, namespace: "control", action: "wait", input: {}, requestId: `r${i}`,
    }).then((reply) => { received.push(reply); return reply; }));
    await vi.waitFor(() => expect(received.some((reply) => reply.error === "Too many pending control requests")).toBe(true));
    expect(active).toBe(8);
    hold = false;
    release.splice(0).forEach((resolve) => resolve());
    const replies = await Promise.all(calls);
    expect(peak).toBe(8);
    expect(replies.filter((reply) => reply.ok)).toHaveLength(32);
  });

  it("releases timed-out handlers and aborts their signal before the CLI deadline", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const grants = new ControlGrants(() => true);
    const token = grants.prepare("lead", true).control;
    let started!: () => void;
    let signal!: AbortSignal;
    let hang = true;
    const server = await startControlServer(grants, async (_call, current) => {
      signal = current;
      started();
      if (hang) {
        await new Promise(() => { /* Simulate an unresponsive injected handler. */ });
      }
      return "done";
    });
    cleanups.push(() => server.close());
    // More than 24 consecutive timeouts must not exhaust the pending budget.
    for (let i = 0; i < 25; i++) {
      const entered = new Promise<void>((resolve) => { started = resolve; });
      const reply = request(server.endpoint, { token, namespace: "control", action: "wait", input: {}, requestId: `r${i}` });
      await entered;
      await vi.advanceTimersByTimeAsync(30_001);
      expect(await reply).toMatchObject({ ok: false, error: "Control request timed out. Retry with the same request ID." });
      expect(signal.aborted).toBe(true);
    }
    hang = false;
    expect(await request(server.endpoint, { token, namespace: "control", action: "list", input: {}, requestId: "last" })).toEqual({ ok: true, result: "done" });
  });
});

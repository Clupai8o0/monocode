import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HostStore } from "./store";
import { HostEngine } from "./engine";
import type { HostProvider } from "./providers";
import type { SendTurnInput } from "../src/integrations/harness/core/types";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.restoreAllMocks();
});

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-control-life-"));
  const store = new HostStore(join(directory, "host.db"));
  const project = store.addProject(directory, "test");
  let input!: SendTurnInput;
  let finish!: () => void;
  const provider: HostProvider = {
    send: async (value) => {
      input = value;
      await new Promise<void>((resolve) => { finish = resolve; });
    },
    stop: async () => { finish?.(); }, cancel: async () => { finish?.(); },
    approve: vi.fn(), answer: vi.fn(), bind: vi.fn(),
  };
  const engine = new HostEngine(store, { claude: provider });
  engine.control.endpoint = "127.0.0.1:1";
  const id = engine.command({ type: "create", commandId: "create", projectId: project.id, harness: "claude", model: "claude:sonnet-5", runtimeMode: "supervised" }).sessionId;
  cleanups.push(async () => {
    await engine.close();
    store.close();
    rmSync(directory, { recursive: true, force: true });
  });
  return { store, engine, id, input: () => input, finish: () => finish() };
}

describe("control settlement and deletion", () => {
  it.each([false, true])("reports a persistence failure once to a managed completion (retry=%s)", async (retry) => {
    const f = setup();
    vi.spyOn(console, "error").mockImplementation(() => {});
    const done = vi.fn();
    f.engine.control.completions.set(f.id, done);
    f.engine.command({ type: "send", commandId: "send", sessionId: f.id, text: "work" });
    await vi.waitFor(() => expect(f.input()).toBeDefined());
    const original = f.store.save.bind(f.store);
    let failures = retry ? 2 : 1;
    vi.spyOn(f.store, "save").mockImplementation((value, event) => {
      if (failures-- > 0) {
        throw new Error("disk full");
      }
      return original(value, event);
    });
    f.input().onEvent({ type: "message.delta", text: "partial" });
    f.input().onEvent({ type: "message.completed" });
    f.finish();
    await vi.waitFor(() => expect(done).toHaveBeenCalledTimes(1), { timeout: 4000 });
    expect(done.mock.calls[0][0]).toMatchObject({ status: "failed" });
    expect(done.mock.calls[0][0].error).toBeTruthy();
  });

  it("preserves a running session's credentials when deletion is refused", async () => {
    const f = setup();
    f.engine.command({ type: "send", commandId: "send", sessionId: f.id, text: "work" });
    await vi.waitFor(() => expect(f.input()).toBeDefined());
    const token = f.engine.control.childEnv(f.id).MONOCODE_APP_TOKEN!;
    expect(() => f.engine.deleteSession(f.id)).toThrow("Stop this session");
    expect(f.engine.control.grants.resolve("app", token)).toBe(f.id);
    await f.engine.stopSession(f.id);
    f.engine.deleteSession(f.id);
    expect(() => f.engine.control.grants.resolve("app", token)).toThrow("unauthorized");
  });
});

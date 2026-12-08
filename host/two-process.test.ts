import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import {
  applySessionSync,
  hostInterruptedMessage,
  type HostDescriptor,
  type HostSession,
  type SessionSync,
} from "../src/features/connections/model/protocol";
import { TwoProcessHarness } from "./two-process-harness";

const fixtures: TwoProcessHarness[] = [];
const cleanupErrors: unknown[] = [];
async function cleanup() {
  const results = await Promise.allSettled(
    fixtures.splice(0).map((fixture) => fixture.cleanup()),
  );
  for (const result of results) {
    if (result.status === "rejected") {
      cleanupErrors.push(result.reason);
      throw result.reason;
    }
  }
}
afterEach(cleanup);
afterAll(async () => {
  // Also clean up if the expected-failure suite's beforeAll fails.
  await cleanup();
  // it.fails inverts hook errors too; teardown failures must still fail the file.
  if (cleanupErrors.length) {
    throw new AggregateError(cleanupErrors, "Two-process cleanup failed");
  }
});

async function setup(provider: "codex" | "claude") {
  const host = new TwoProcessHarness();
  fixtures.push(host);
  await host.prepare();
  await host.start();
  const sessionId = await host.createSession(provider);
  let known: HostSession | undefined;
  const revisions: number[] = [];
  const kinds: SessionSync["kind"][] = [];
  const updates: SessionSync[] = [];
  const sync = async () => {
    const update = await host.rpc<SessionSync>("sessions.sync", {
      sessionId,
      revision: known?.revision,
    });
    const previous = known?.revision;
    known = applySessionSync(known, update);
    if (previous !== undefined) {
      expect(known.revision).toBeGreaterThanOrEqual(previous);
      if (update.kind !== "unchanged") {
        expect(known.revision).toBeGreaterThan(previous);
      }
    }
    revisions.push(known.revision);
    kinds.push(update.kind);
    updates.push(update);
    return known;
  };
  const until = async (ready: (value: HostSession) => boolean) => {
    const deadline = performance.now() + 7_000;
    while (true) {
      const value = await sync();
      if (ready(value)) {
        return value;
      }
      if (performance.now() >= deadline) {
        throw new Error(
          `Session did not reach the expected state: ${JSON.stringify(value)}`,
        );
      }
      await delay(25);
    }
  };
  await sync();
  return { host, sessionId, until, revisions, kinds, updates };
}

function expectSettled(value: HostSession, status: "idle" | "interrupted") {
  expect(value.status).toBe(status);
  expect(value.session.busy).toBe(false);
  expect(value.session.blocks.every((block) => !block.streaming)).toBe(true);
}

describe.each(["codex", "claude"] as const)(
  "two-process %s sessions",
  (provider) => {
    it("finishes a running tool after the sync connection is cut", async () => {
      const { host, sessionId, until, revisions, kinds, updates } =
        await setup(provider);
      await host.send(sessionId, "[[fake:tool secs=3]]");
      const running = await until(
        (value) =>
          value.status === "running" &&
          value.session.busy === true &&
          value.session.blocks.some(
            (block) => block.role === "tool" && block.streaming,
          ),
      );
      const error = await host.cutSync(sessionId, running.revision);
      expect(error).toMatchObject({ code: "ABORT_ERR" });
      const reconnectIndex = updates.length;
      // Deliberate network outage, not a completion assertion: no requests for 1s.
      await delay(1_000);
      const completed = await until((value) => value.status === "idle");
      expectSettled(completed, "idle");
      expect(completed.revision).toBeGreaterThan(running.revision);
      const replies = completed.session.blocks.filter(
        (block) => block.role === "assistant",
      );
      expect(replies).toHaveLength(1);
      expect(replies[0].text.match(/Shell completed\./g)).toHaveLength(1);
      expect(replies[0].text).toMatch(
        /^Shell completed\. model=\S+ effort=\S+\n$/,
      );
      expect(
        completed.session.blocks.filter((block) => block.role === "user"),
      ).toHaveLength(1);
      expect(
        completed.session.blocks.find((block) => block.tool)?.tool?.status,
      ).toBe("completed");
      expect(kinds[0]).toBe("snapshot");
      expect(
        updates
          .slice(reconnectIndex)
          .find((update) => update.kind !== "unchanged"),
      ).toMatchObject({ kind: "delta", base: running.revision });
      await until((value) => {
        expect(value.session.blocks).toEqual(completed.session.blocks);
        return kinds.at(-1) === "unchanged";
      });
      expect(revisions).toEqual([...revisions].sort((a, b) => a - b));
    });

    for (const lifecycle of ["SIGKILL", "stop", "update"] as const) {
      it(`interrupts a hanging turn after ${lifecycle} and accepts the next message`, async () => {
        const { host, sessionId, until } = await setup(provider);
        const before = await host.rpc<HostDescriptor>("environment.describe", {});
        expect(before.boot?.lastStop).toBeUndefined();
        await host.send(sessionId, "[[fake:hang]]");
        const running = await until(
          (value) =>
            value.status === "running" &&
            value.session.busy === true &&
            value.session.blocks.some(
              (block) =>
                block.role === "assistant" &&
                block.text.includes("Waiting for interrupt."),
            ),
        );
        const agents = host.agents();
        expect(agents.some((agent) => agent.provider === provider)).toBe(true);
        expect(agents.some((agent) => host.isAlive(agent.pid))).toBe(true);
        const stopped = await host.stop(lifecycle);
        // Check before starting another host: recovery must not mask an orphan.
        await host.waitForAgentsToExit();
        await host.start();
        const after = await host.rpc<HostDescriptor>("environment.describe", {});
        expect(after.boot?.bootId).not.toBe(before.boot?.bootId);
        expect(after.boot?.lastStop).toMatchObject({
          reason: lifecycle === "SIGKILL" ? "crashed" : lifecycle === "update" ? "update" : "stopped",
          at: lifecycle === "SIGKILL" ? null : expect.any(Number),
        });
        const reason =
          lifecycle === "SIGKILL"
            ? hostInterruptedMessage("crashed")
            : hostInterruptedMessage(lifecycle === "update" ? "update" : "stopped");
        const interrupted = await until(
          (value) => value.status === "interrupted",
        );
        expectSettled(interrupted, "interrupted");
        expect(interrupted.revision).toBeGreaterThan(running.revision);
        expect(
          interrupted.session.blocks.filter(
            (block) => block.role === "system" && block.text === reason,
          ),
        ).toHaveLength(1);
        expect(interrupted.session.blocks.filter((block) => block.role === "system" && block.text.includes("This turn was interrupted")))
          .toHaveLength(1);
        await host.send(sessionId, "[[fake:reply]] after interruption");
        const completed = await until((value) => value.status === "idle");
        expectSettled(completed, "idle");
        const replies = completed.session.blocks.filter(
          (block) =>
            block.role === "assistant" && block.text.includes("**Fake reply**"),
        );
        expect(replies).toHaveLength(1);
        expect(replies[0].text).toContain("You said: after interruption");
        expect(
          completed.session.blocks.filter((block) => block.role === "user"),
        ).toHaveLength(2);
        expect(
          completed.session.blocks.filter((block) => block.text === reason),
        ).toHaveLength(1);
        await host.waitForHostExit(stopped);
      });
    }
  },
);

describe("Codex graceful host process exit", () => {
  let host: TwoProcessHarness;
  let stopped: ChildProcessWithoutNullStreams;
  beforeAll(async () => {
    const fixture = await setup("codex");
    host = fixture.host;
    await host.send(fixture.sessionId, "[[fake:hang]]");
    await fixture.until(
      (value) =>
        value.status === "running" &&
        value.session.blocks.some(
          (block) =>
            block.role === "assistant" &&
            block.text.includes("Waiting for interrupt."),
        ),
    );
    stopped = await host.stop("stop");
    await host.waitForAgentsToExit();
  });

  // monocode-bugs#3: Codex's 45s title-generation timer used to keep the host alive after stop.
  it(
    "exits promptly after lifecycle stop during a Codex turn",
    async () => {
      await host.waitForHostExit(stopped);
    },
  );
});

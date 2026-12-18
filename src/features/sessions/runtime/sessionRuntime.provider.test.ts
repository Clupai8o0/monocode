import { describe, expect, it, vi } from "vitest";
import {
  registerHarness,
  resetHarnessIdlePark,
  type HarnessAdapter,
} from "../../../integrations/harness/core/registry";
import type { ProviderSessionWatcher } from "../../../integrations/harness/core/types";
import { createRegistryTurnPort } from "./registryTurnPort";
import {
  STOP_KILL_AFTER_MS,
  TurnNotReadyError,
  type PersistedRuntime,
} from "./runtimeTypes";
import { createSessionRuntime } from "./sessionRuntime";
import { flush, job, message, refused, setup } from "./sessionRuntime.testkit";

const mocks = vi.hoisted(() => ({
  report: vi.fn(),
}));

vi.mock("../../../platform/errors/report", () => ({ report: mocks.report }));

describe("SessionRuntime provider turns and jobs", () => {
  it("subscribes to port.watch once at creation and unsubscribes on dispose", async () => {
    const h = setup();
    expect(h.port.watch).toHaveBeenCalledTimes(1);
    expect(h.watch.active).toBe(true);
    await h.runtime.dispose();
    expect(h.watch.unwatch).toHaveBeenCalledTimes(1);
    expect(h.watch.active).toBe(false);
  });

  it("works when port.watch is omitted", async () => {
    const runtime = createSessionRuntime({
      sessionId: "no-watch",
      port: {
        start: () => new Promise(() => {}),
        steer: async () => {},
        cancel: async () => {},
        kill: async () => {},
        respondApproval: () => {},
        respondQuestion: () => {},
      },
    });
    expect(runtime.snapshot().jobs).toEqual([]);
    await runtime.dispose();
  });

  it.each([
    ["job", "provider turn: woken by a finished job"],
    ["follow-up", "provider turn: late follow-up"],
  ] as const)(
    "runs an idle provider turn (%s), forwards events, pumps queued messages, and takes steers",
    async (origin, expectedReason) => {
      const h = setup();
      const sink = h.watch.turnStarted(origin);
      const started = h.runtime.snapshot();
      expect(started).toMatchObject({
        phase: "running",
        turn: {
          seq: 1,
          origin,
          request: { id: "provider:1", text: "", attachments: [] },
          startedAt: 100,
          acceptedAt: 100,
        },
      });
      expect(started.log.at(-1)?.reason).toBe(expectedReason);

      // accepted() is a no-op on a provider turn.
      sink.accepted();
      expect(h.runtime.snapshot()).toBe(started);

      sink.event({ type: "message.delta", text: "woken reply" });
      sink.event({
        type: "approval.requested",
        requestId: 42,
        title: "Run check",
      });
      expect(h.onEvent).toHaveBeenCalledTimes(2);
      expect(h.runtime.snapshot().requests).toMatchObject([
        { kind: "approval", requestId: 42, turnSeq: 1, status: "pending" },
      ]);
      expect(
        h.runtime.dispatch({
          type: "approve",
          requestId: 42,
          decision: "allow",
        }).accepted,
      ).toBe(true);
      expect(h.port.respondApproval).toHaveBeenCalledWith(42, "allow");

      // Default send queues; steer mode steers into the running provider turn.
      h.send("queued-next");
      expect(h.ids()).toEqual(["queued-next"]);
      h.send("steered-now", "steer");
      expect(h.port.steer).toHaveBeenCalledTimes(1);
      expect(h.steers[0].message.id).toBe("steered-now");
      h.steers[0].resolve();
      await flush();

      h.watch.turnEnded({ status: "completed" });
      await flush();

      // Requests cleared and the queued message pumped right after turnEnded.
      expect(h.runtime.snapshot().requests).toEqual([]);
      expect(h.runtime.snapshot().lastEnding).toEqual({
        status: "completed",
        at: 100,
      });
      expect(h.turns).toHaveLength(1);
      expect(h.turns[0].request.id).toBe("queued-next");

      // Events on the settled provider turn sink are dropped.
      const eventCount = h.onEvent.mock.calls.length;
      sink.event({ type: "message.delta", text: "after end" });
      expect(h.onEvent).toHaveBeenCalledTimes(eventCount);

      h.turns[0].sink.accepted();
      h.turns[0].resolve({ status: "completed" });
      await flush();
      expect(h.runtime.snapshot().phase).toBe("idle");
    },
  );

  it("keeps everything a provider turn says after a message is sent during it", async () => {
    const h = setup();
    const sink = h.watch.turnStarted("follow-up");
    sink.event({ type: "message.delta", text: "before " });
    h.send("sent-meanwhile");
    sink.event({ type: "message.delta", text: "after" });
    expect(h.onEvent.mock.calls.map(([event]) => event)).toEqual([
      { type: "message.delta", text: "before " },
      { type: "message.delta", text: "after" },
    ]);
    expect(h.turns).toHaveLength(0);
    h.watch.turnEnded({ status: "completed" });
    await flush();
    expect(h.turns[0].request.id).toBe("sent-meanwhile");
  });

  it("re-queues a steer that misses the end of a provider turn and pumps it next", async () => {
    const h = setup();
    h.watch.turnStarted("job");
    h.send("missed-steer", "steer");
    h.watch.turnEnded({ status: "completed" });
    await flush();
    expect(h.turns).toHaveLength(0);
    h.steers[0].reject(new TurnNotReadyError("turn ended"));
    await flush();
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0].request.id).toBe("missed-steer");
  });

  it("stops a provider turn via cancel and ends stopped", async () => {
    const h = setup();
    h.watch.turnStarted("job");
    h.send("held-on-stop", "queue");
    expect(h.runtime.dispatch({ type: "stop" }).accepted).toBe(true);
    expect(h.runtime.snapshot().phase).toBe("stopping");
    expect(h.port.cancel).toHaveBeenCalledTimes(1);

    h.watch.turnEnded({ status: "interrupted" });
    await flush();
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      lastEnding: { status: "stopped", at: 100 },
      queuePaused: true,
      heldIds: ["held-on-stop"],
      holdReason: "stopped",
    });
    expect(h.timers.size).toBe(0);
    expect(h.port.kill).not.toHaveBeenCalled();
  });

  it("kills a deaf provider turn after 1500 ms and ignores its late turnEnded", async () => {
    const h = setup();
    const sink = h.watch.turnStarted("job");
    h.runtime.dispatch({ type: "stop" });
    h.advance(STOP_KILL_AFTER_MS - 1);
    expect(h.port.kill).not.toHaveBeenCalled();
    h.advance(1);
    await flush();
    expect(h.port.kill).toHaveBeenCalledTimes(1);
    expect(h.runtime.snapshot()).toMatchObject({
      phase: "idle",
      lastEnding: { status: "stopped" },
    });
    expect(h.runtime.snapshot().log.slice(-2).map((entry) => entry.reason)).toEqual([
      "stop fallback: killed after 1500 ms",
      "stop confirmed",
    ]);

    const settledSnapshot = h.runtime.snapshot();
    h.watch.turnEnded({ status: "completed" });
    sink.event({ type: "message.delta", text: "late" });
    expect(h.runtime.snapshot()).toBe(settledSnapshot);
    expect(h.onEvent).not.toHaveBeenCalled();
  });

  it("ignores duplicate turnEnded or turnEnded when no provider turn is active", () => {
    const h = setup();
    const initial = h.runtime.snapshot();
    h.watch.turnEnded({ status: "completed" });
    expect(h.runtime.snapshot()).toBe(initial);
    expect(h.log).toHaveBeenCalledTimes(1);

    h.watch.turnStarted("job");
    h.watch.turnEnded({ status: "completed" });
    const afterFirst = h.runtime.snapshot();
    expect(afterFirst.phase).toBe("idle");

    h.watch.turnEnded({ status: "failed", error: "duplicate" });
    expect(h.runtime.snapshot()).toBe(afterFirst);
    expect(
      h.log.mock.calls.some(([entry]) =>
        entry.reason.includes("ended after settle"),
      ),
    ).toBe(true);
  });

  it("marks a failed provider turn failed with placeholder request, refuses retry, and allows next send", async () => {
    const h = setup({ providerLabel: "Claude" });
    const sink = h.watch.turnStarted("job");
    h.send("waiting", "queue");
    sink.event({ type: "usage.limited", resetsAt: new Date(2026, 0, 1, 9, 30).getTime() });
    h.watch.turnEnded({ status: "failed", error: "rate limit" });
    await flush();

    expect(h.runtime.snapshot()).toMatchObject({
      phase: "failed",
      queuePaused: true,
      heldIds: ["waiting"],
      holdReason: "failed",
      lastEnding: { status: "failed", kind: "limit" },
      failure: {
        kind: "limit",
        message: "Claude hit its usage limit. It resets at 09:30.",
        request: { id: "provider:1", text: "", attachments: [] },
      },
    });
    refused(h.runtime.dispatch({ type: "retry" }), "not-failed");

    expect(h.send("fresh").accepted).toBe(true);
    expect(h.turns).toHaveLength(1);
    expect(h.turns[0].request.id).toBe("fresh");
    expect(h.runtime.snapshot().turn?.origin).toBeUndefined();
    expect(h.runtime.snapshot().failure).toBeUndefined();
  });

  it("joins a starting sent turn without creating a second turn and ignores its end", async () => {
    const h = setup();
    h.send("user-msg");
    expect(h.runtime.snapshot().phase).toBe("starting");
    expect(h.runtime.snapshot().turn?.seq).toBe(1);

    const joinedSink = h.watch.turnStarted("follow-up");
    const afterJoin = h.runtime.snapshot();
    expect(afterJoin.phase).toBe("starting");
    expect(afterJoin.turn?.seq).toBe(1);
    expect(afterJoin.turn?.origin).toBeUndefined();
    expect(afterJoin.turn?.request.id).toBe("user-msg");
    expect(afterJoin.log.at(-1)?.reason).toContain("joined active turn");
    expect(h.turns).toHaveLength(1);

    // Events on the joined sink forward into the active sent turn.
    joinedSink.event({ type: "message.delta", text: "joined chunk" });
    expect(h.onEvent).toHaveBeenCalledWith({
      type: "message.delta",
      text: "joined chunk",
    });

    // Ending the joined provider turn is ignored and does not settle the sent turn.
    const beforeEnd = h.runtime.snapshot();
    h.watch.turnEnded({ status: "completed" });
    expect(h.runtime.snapshot()).toBe(beforeEnd);
    expect(h.runtime.snapshot().phase).toBe("starting");

    h.turns[0].sink.accepted();
    h.turns[0].resolve({ status: "completed" });
    await flush();
    expect(h.runtime.snapshot().phase).toBe("idle");
  });

  it("replaces jobs only when changed, stops known jobs, and reports stopJob errors", async () => {
    mocks.report.mockClear();
    const h = setup();
    const r0 = h.runtime.snapshot().revision;
    h.watch.jobs([]);
    expect(h.runtime.snapshot().revision).toBe(r0);

    const j1 = job("j1", { description: "sleep 240" });
    const j2 = job("j2", { kind: "agent" });
    h.watch.jobs([j1, j2]);
    const r1 = h.runtime.snapshot().revision;
    expect(r1).toBe(r0 + 1);
    expect(h.runtime.snapshot().jobs).toEqual([j1, j2]);
    // Jobs are never saved to PersistedRuntime.
    expect(h.persist.mock.calls.at(-1)?.[0]).not.toHaveProperty("jobs");

    // Identical job list (fresh object copies) does not bump revision.
    h.watch.jobs([{ ...j1 }, { ...j2 }]);
    expect(h.runtime.snapshot().revision).toBe(r1);

    // Unknown job is rejected.
    refused(
      h.runtime.dispatch({ type: "job.stop", id: "unknown" }),
      "unknown-job",
    );
    expect(h.port.stopJob).not.toHaveBeenCalled();

    // Known job dispatches to port.stopJob; list stays until port reports change.
    expect(h.runtime.dispatch({ type: "job.stop", id: "j1" })).toEqual({
      accepted: true,
      revision: r1,
    });
    expect(h.port.stopJob).toHaveBeenCalledWith("j1");
    expect(h.runtime.snapshot().jobs).toEqual([j1, j2]);

    h.watch.jobs([j2]);
    expect(h.runtime.snapshot().jobs).toEqual([j2]);
    expect(h.runtime.snapshot().revision).toBe(r1 + 1);

    // Async rejection from stopJob is reported via platform error reporter.
    h.port.stopJob.mockRejectedValueOnce(new Error("cannot signal task"));
    expect(h.runtime.dispatch({ type: "job.stop", id: "j2" }).accepted).toBe(
      true,
    );
    await flush();
    expect(mocks.report).toHaveBeenCalledWith(
      expect.any(Error),
      "sessionRuntime.jobStop",
    );
  });

  it("restores a busy provider turn as interrupted and refuses retry on a restored failed provider turn", () => {
    const busySave: PersistedRuntime = {
      sessionId: "test",
      phase: "running",
      turn: {
        seq: 4,
        origin: "job",
        request: { id: "provider:4", text: "", attachments: [] },
        startedAt: 10,
        acceptedAt: 10,
      },
      queue: [message("q1")],
      queuePaused: false,
    };
    const restoredBusy = setup({ restore: busySave });
    expect(restoredBusy.runtime.snapshot()).toMatchObject({
      phase: "interrupted",
      lastEnding: { status: "interrupted", reason: "app-quit" },
      jobs: [],
      heldIds: ["q1"],
      queuePaused: true,
    });

    const failedSave: PersistedRuntime = {
      sessionId: "test",
      phase: "failed",
      turn: {
        seq: 5,
        origin: "job",
        request: { id: "provider:5", text: "", attachments: [] },
        startedAt: 20,
        acceptedAt: 20,
      },
      failure: {
        kind: "crash",
        message: "Claude stopped unexpectedly: boom",
        request: { id: "provider:5", text: "", attachments: [] },
      },
      queue: [],
      queuePaused: false,
    };
    const restoredFailed = setup({ restore: failedSave });
    refused(restoredFailed.runtime.dispatch({ type: "retry" }), "not-failed");
    expect(restoredFailed.send("after-restore").accepted).toBe(true);
    expect(restoredFailed.turns[0].request.id).toBe("after-restore");
  });

  it("wires watch and stopJob through createRegistryTurnPort and cancels provider turns", async () => {
    let sessionWatcher: ProviderSessionWatcher | undefined;
    const unwatch = vi.fn(() => {
      sessionWatcher = undefined;
    });
    const cancelTurn = vi.fn(async () => {});
    const stopJob = vi.fn(async () => {});
    const fakeAdapter: HarnessAdapter = {
      id: "claude",
      live: true,
      sendTurn: async () => {},
      steerTurn: async () => {},
      cancelTurn,
      respondApproval: () => {},
      stopSession: async () => {},
      forgetSession: async () => {},
      bindSession: () => {},
      watchSession: (_id, watcher) => {
        sessionWatcher = watcher;
        return unwatch;
      },
      stopJob,
    };
    registerHarness(fakeAdapter);

    const onEvent = vi.fn();
    const port = createRegistryTurnPort(() => ({
      harness: "claude",
      sessionId: "reg-1",
      cwd: "/project",
      model: "claude-opus-4-6",
      runtimeMode: "full-access",
    }));
    const runtime = createSessionRuntime({
      sessionId: "reg-1",
      port,
      onEvent,
    });

    expect(sessionWatcher).toBeDefined();
    sessionWatcher!.jobs([job("bg-1")]);
    expect(runtime.snapshot().jobs).toEqual([job("bg-1")]);
    expect(runtime.dispatch({ type: "job.stop", id: "bg-1" }).accepted).toBe(
      true,
    );
    expect(stopJob).toHaveBeenCalledWith("reg-1", "bg-1");

    const emit = sessionWatcher!.turnStarted("job");
    expect(runtime.snapshot().phase).toBe("running");
    emit({ type: "message.delta", text: "from registry" });
    expect(onEvent).toHaveBeenCalledWith({
      type: "message.delta",
      text: "from registry",
    });

    runtime.dispatch({ type: "stop" });
    expect(cancelTurn).toHaveBeenCalledWith("reg-1");
    sessionWatcher!.turnEnded({ status: "interrupted" });
    await flush();
    expect(runtime.snapshot().phase).toBe("idle");

    await runtime.dispose();
    resetHarnessIdlePark();
    expect(unwatch).toHaveBeenCalledTimes(1);
  });
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvents } from "../../../integrations/harness/core/apply";
import { acquireHarnessBridge, configureChildBackend, killChild, spawnChild } from "../../../integrations/harness/core/child";
import { buildFreshHandoffBrief, carriedFollowUps, handoffOffer, handoffStillValid } from "../model/freshHandoff";
import { userPaused } from "../model/queueHolds";
import { STOP_KILL_AFTER_MS } from "./runtimeTypes";
import type { AgentJob, QueuedMessage, Session } from "../model/session";
import { newSession } from "../model/session";
import {
  disposeRuntime,
  ensureRuntime,
  loadRuntimeState,
  owningRuntime,
  projectRuntime,
  resetRuntimes,
  retryOptions,
  runtimeFor,
  runtimeIdle,
  runtimeNotice,
  saveRuntimeState,
  takeOverMovedQueue,
  usesSessionRuntime,
  type AppTurnHooks,
} from "./appRuntimes";
import type {
  PortSessionHandler,
  PortTurnResult,
  RuntimeSnapshot,
  TurnSink,
} from "./runtimeTypes";

const message = (id: string, text = id): QueuedMessage => ({
  id,
  text,
  attachments: [],
});

function codexSession(extra: Partial<Session> = {}): Session {
  return { ...newSession("codex", "/project"), ...extra };
}

function claudeSession(extra: Partial<Session> = {}): Session {
  return { ...newSession("claude", "/project"), ...extra };
}

function hooks(overrides: Partial<AppTurnHooks> = {}) {
  const turns: {
    request: QueuedMessage;
    sink: TurnSink;
    finish: (result: PortTurnResult) => void;
  }[] = [];
  const changed: RuntimeSnapshot[] = [];
  const value: AppTurnHooks = {
    startTurn: (_id, request, sink) =>
      new Promise((resolve) => {
        turns.push({ request, sink, finish: resolve });
      }),
    steerTurn: async () => undefined,
    cancelTurn: async () => {
      turns.at(-1)?.finish({ status: "interrupted" });
    },
    killTurn: async () => undefined,
    respondApproval: () => undefined,
    respondQuestion: () => undefined,
    changed: (_id, snapshot) => {
      changed.push(snapshot);
    },
    ...overrides,
  };
  return { value, turns, changed };
}

beforeEach(() => {
  localStorage.clear();
  resetRuntimes();
});
afterEach(() => {
  resetRuntimes();
});

describe("usesSessionRuntime", () => {
  it("covers local Codex and Claude chats only", () => {
    expect(usesSessionRuntime({ harness: "codex" }, false)).toBe(true);
    expect(usesSessionRuntime({ harness: "codex" }, true)).toBe(false);
    expect(usesSessionRuntime({ harness: "claude" }, false)).toBe(true);
    expect(usesSessionRuntime({ harness: "claude" }, true)).toBe(false);
    expect(usesSessionRuntime({ harness: "cursor" }, false)).toBe(false);
  });
});

describe("saved state", () => {
  it("round-trips and drops live file paths", () => {
    saveRuntimeState({
      sessionId: "s1",
      phase: "running",
      queue: [
        {
          ...message("q1"),
          attachments: [
            { name: "a.png", path: "/tmp/a.png", copyFromPath: "/src/a.png" } as never,
          ],
        },
      ],
      queuePaused: false,
    });
    const loaded = loadRuntimeState("s1");
    expect(loaded?.phase).toBe("running");
    expect(loaded?.queue[0].attachments[0]).not.toHaveProperty("copyFromPath");
  });

  it("ignores state saved for another session or broken JSON", () => {
    localStorage.setItem(
      "monocode.sessionRuntime.v1:s2",
      JSON.stringify({ sessionId: "other", queue: [] }),
    );
    expect(loadRuntimeState("s2")).toBeUndefined();
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    localStorage.setItem("monocode.sessionRuntime.v1:s3", "{");
    expect(loadRuntimeState("s3")).toBeUndefined();
    spy.mockRestore();
  });
});

describe("ensureRuntime", () => {
  it("restores a turn cut off by a quit as interrupted, queue paused, and draws it", () => {
    const session = codexSession();
    saveRuntimeState({
      sessionId: session.id,
      phase: "running",
      turn: { seq: 1, request: message("t1"), startedAt: 1 },
      queue: [message("q1")],
      queuePaused: false,
    });
    const { value, changed } = hooks();
    const runtime = ensureRuntime(session, () => value);
    const snapshot = runtime.snapshot();
    expect(snapshot.phase).toBe("interrupted");
    expect(snapshot.queuePaused).toBe(true);
    expect(snapshot.queue.map((m) => m.id)).toEqual(["q1"]);
    // The restored state is drawn once without waiting for a change.
    expect(changed.at(-1)).toBe(snapshot);
    expect(ensureRuntime(session, () => value)).toBe(runtime);
  });

  it("adopts the session store's queue when nothing was saved", () => {
    const session = codexSession({
      queuedMessages: [message("a"), message("b")],
      queueStatus: "paused",
    });
    const { value } = hooks();
    const snapshot = ensureRuntime(session, () => value).snapshot();
    expect(snapshot.queue.map((m) => m.id)).toEqual(["a", "b"]);
    expect(snapshot.queuePaused).toBe(true);
  });

  it("saves every change so a reopen sees it", async () => {
    const session = codexSession();
    const { value, turns } = hooks();
    const runtime = ensureRuntime(session, () => value);
    runtime.dispatch({ type: "send", message: message("first") });
    runtime.dispatch({ type: "send", message: message("later"), mode: "queue" });
    expect(loadRuntimeState(session.id)?.queue.map((m) => m.id)).toEqual(["later"]);
    expect(BUSY.has(loadRuntimeState(session.id)!.phase)).toBe(true);
    turns[0].sink.accepted();
    turns[0].finish({ status: "completed" });
    await vi.waitFor(() => expect(turns).toHaveLength(2));
    expect(turns[1].request.id).toBe("later");
  });

  it("disposeRuntime forgets the saved state when asked", async () => {
    const session = codexSession();
    const { value } = hooks();
    ensureRuntime(session, () => value).dispatch({
      type: "send",
      message: message("x"),
    });
    expect(loadRuntimeState(session.id)).toBeDefined();
    await disposeRuntime(session.id, true);
    expect(runtimeFor(session.id)).toBeUndefined();
    expect(loadRuntimeState(session.id)).toBeUndefined();
  });
});

const BUSY = new Set(["starting", "running", "stopping"]);

describe("runtimeIdle", () => {
  it.each([true, false])("blocks a long handoff until the stop is confirmed (success: %s)", async (success) => {
    vi.useFakeTimers();
    try {
      let session = codexSession({
        blocks: [{ id: "u", role: "user", text: "keep going" }],
        context: { used: 200_000 },
      });
      let finish!: () => void;
      const { value } = hooks({
        cancelTurn: async () => {},
        killTurn: () => new Promise<void>((resolve, reject) => {
          finish = () => success ? resolve() : reject(new Error("unconfirmed"));
        }),
        changed: (_, snapshot) => { session = projectRuntime(session, snapshot); },
      });
      const runtime = ensureRuntime(session, () => value);
      runtime.dispatch({ type: "send", message: message("x") });
      runtime.dispatch({ type: "stop" });
      await vi.advanceTimersByTimeAsync(STOP_KILL_AFTER_MS);
      expect(session.busy).toBe(false);
      expect(handoffOffer(session)).toBeNull();
      finish();
      await vi.advanceTimersByTimeAsync(0);
      if (success) {
        expect(handoffOffer(session)?.reason).toBe("long");
      } else {
        expect(handoffOffer(session)).toBeNull();
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits for the stopped child's exit even after the kill is acknowledged", async () => {
    vi.useFakeTimers();
    let exit!: (payload: { sessionId: string; pid: number; code: null; treeExited: boolean }) => void;
    configureChildBackend({
      invoke: async <T>() => 42 as T,
      listen: async <T>(name: string, handler: (event: { payload: T }) => void) => {
        if (name === "harness-exit") exit = (payload) => handler({ payload: payload as T });
        return () => {};
      },
    });
    const release = await acquireHarnessBridge();
    try {
      const session = codexSession();
      const { value } = hooks({ cancelTurn: async () => {}, killTurn: killChild });
      const runtime = ensureRuntime(session, () => value);
      runtime.dispatch({ type: "send", message: message("x") });
      await spawnChild(session.id, "fake", [], "/repo");
      runtime.dispatch({ type: "stop" });
      await vi.advanceTimersByTimeAsync(STOP_KILL_AFTER_MS);
      await runtimeIdle(runtime);
      const done = vi.fn();
      const stopped = runtime.stopped().then(done);
      exit({ sessionId: session.id, pid: 41, code: null, treeExited: true });
      await vi.advanceTimersByTimeAsync(1000);
      expect(done).not.toHaveBeenCalled();
      exit({ sessionId: session.id, pid: 42, code: null, treeExited: true });
      await stopped;
      expect(done).toHaveBeenCalledOnce();
    } finally {
      release();
      await vi.advanceTimersByTimeAsync(0);
      vi.useRealTimers();
    }
  });

  it("resolves once a stopped turn settles", async () => {
    const session = codexSession();
    const { value, turns } = hooks();
    const runtime = ensureRuntime(session, () => value);
    runtime.dispatch({ type: "send", message: message("x") });
    turns[0].sink.accepted();
    let idle = false;
    void runtimeIdle(runtime).then(() => {
      idle = true;
    });
    expect(idle).toBe(false);
    runtime.dispatch({ type: "stop" });
    await vi.waitFor(() => expect(idle).toBe(true));
    expect(runtime.snapshot().lastEnding?.status).toBe("stopped");
  });

  it("resolves when the runtime is dropped by an earlier listener of the same change", async () => {
    const session = codexSession();
    const h = hooks({
      changed: (id, snapshot) => {
        if (snapshot.phase === "idle" && snapshot.lastEnding) void disposeRuntime(id, true);
      },
    });
    const runtime = ensureRuntime(session, () => h.value);
    runtime.dispatch({ type: "send", message: message("x") });
    h.turns[0].sink.accepted();
    let idle = false;
    void runtimeIdle(runtime).then(() => {
      idle = true;
    });
    h.turns[0].finish({ status: "completed" });
    await vi.waitFor(() => expect(idle).toBe(true));
    expect(runtimeFor(session.id)).toBeUndefined();
  });
});

describe("projectRuntime", () => {
  it.each([false, true])("keeps the first limit handoff valid when it takes the queue hold (queued: %s)", async (queued) => {
    let session = codexSession({
      blocks: [{ id: "u", role: "user", text: "keep going" }],
    });
    const { value, turns } = hooks({
      changed: (_, snapshot) => { session = projectRuntime(session, snapshot); },
    });
    const runtime = ensureRuntime(session, () => value);
    runtime.dispatch({ type: "send", message: message("keep going") });
    turns[0].sink.accepted();
    if (queued) {
      runtime.dispatch({ type: "send", mode: "queue", message: message("then add tests") });
      runtime.dispatch({ type: "send", mode: "queue", message: message("update the docs") });
    }
    // Codex reports the error before the turn finishes checkpointing.
    const error = { type: "session.error", message: "Usage limit reached" } as const;
    const limit = { type: "usage.limited" } as const;
    for (const event of [error, limit]) {
      turns[0].sink.event(event);
      session = applyHarnessEvents(session, [event]);
    }
    // Auto consumes the first offer, so it must wait for the runtime too.
    expect(session.usageLimit).toBeDefined();
    expect(handoffOffer(session)).toBeNull();
    turns[0].finish({ status: "failed", error: error.message });
    await runtimeIdle(runtime);

    const initial = session;
    const offer = { reason: "limit" } as const;
    expect(handoffOffer(initial)).toEqual(offer);
    runtime.dispatch({ type: "queue.hold", owner: "handoff", key: "new" });
    expect(handoffStillValid(initial, session, offer)).toBe(true);
    const { holds } = runtime.snapshot();
    const followUps = carriedFollowUps(session, userPaused(holds), holds);
    const brief = buildFreshHandoffBrief({ session, offer, followUps });
    expect(brief).toContain("You are continuing work");
    if (queued) {
      expect(brief).toMatch(/then add tests[\s\S]*update the docs/);
    }
    expect(turns).toHaveLength(1);
  });

  it("writes busy, queue and sending onto the session, and keeps identity when unchanged", () => {
    const session = codexSession();
    const { value, turns } = hooks();
    const runtime = ensureRuntime(session, () => value);
    runtime.dispatch({ type: "send", message: message("x") });
    turns[0].sink.accepted();
    runtime.dispatch({ type: "send", message: message("y"), mode: "queue" });
    const projected = projectRuntime(session, runtime.snapshot());
    expect(projected.busy).toBe(true);
    expect(projected.turnReady).toBe(true);
    expect(projected.queuedMessages?.map((m) => m.id)).toEqual(["y"]);
    expect(projected.queueStatus).toBe("active");
    expect(projectRuntime(projected, runtime.snapshot())).toBe(projected);
  });

  it("projects background jobs and provider-turn busy onto a Claude session", () => {
    let watcher: PortSessionHandler | undefined;
    const stopJob = vi.fn(async () => undefined);
    const session = claudeSession();
    const h = hooks({
      watchSession: (_id, handler) => {
        watcher = handler;
        return () => {
          watcher = undefined;
        };
      },
      stopJob,
    });
    const runtime = ensureRuntime(session, () => h.value);
    expect(watcher).toBeDefined();

    const sampleJob: AgentJob = {
      id: "task-1",
      description: "sleep 240",
      kind: "shell",
      startedAt: 500,
    };
    watcher!.jobs([sampleJob]);
    const withJob = projectRuntime(session, runtime.snapshot());
    expect(withJob.busy).toBe(false);
    expect(withJob.jobs).toEqual([sampleJob]);
    expect(projectRuntime(withJob, runtime.snapshot())).toBe(withJob);

    expect(runtime.dispatch({ type: "job.stop", id: "task-1" }).accepted).toBe(true);
    expect(stopJob).toHaveBeenCalledWith(session.id, "task-1");

    watcher!.turnStarted("job");
    const duringProviderTurn = projectRuntime(withJob, runtime.snapshot());
    expect(duringProviderTurn.busy).toBe(true);
    expect(duringProviderTurn.turnReady).toBe(true);
    expect(duringProviderTurn.jobs).toEqual([sampleJob]);

    watcher!.turnEnded({ status: "failed", error: "connection reset" });
    const afterFailure = projectRuntime(duringProviderTurn, runtime.snapshot());
    expect(afterFailure.busy).toBe(false);
    expect(afterFailure.turnReady).toBe(false);
    expect(runtimeNotice(runtime.snapshot())).toEqual({
      text: "Claude stopped unexpectedly: connection reset",
      retry: false,
    });

    watcher!.jobs([]);
    const cleared = projectRuntime(afterFailure, runtime.snapshot());
    expect(cleared.jobs).toBeUndefined();
  });
});

describe("runtimeNotice", () => {
  it("offers Retry for sent-turn failures only", () => {
    const base: RuntimeSnapshot = {
      sessionId: "s",
      revision: 1,
      phase: "idle",
      queue: [],
      heldIds: [],
      queuePaused: false,
      pendingSteers: [],
      steeringIds: [],
      requests: [],
      jobs: [],
      log: [],
    };
    expect(runtimeNotice(base)).toBeUndefined();
    expect(
      runtimeNotice({
        ...base,
        phase: "failed",
        failure: {
          kind: "limit",
          message: "Codex hit its usage limit.",
          request: message("r"),
        },
      }),
    ).toEqual({ text: "Codex hit its usage limit.", retry: true });
    expect(
      runtimeNotice({
        ...base,
        phase: "failed",
        turn: {
          seq: 1,
          origin: "job",
          request: { id: "provider:1", text: "", attachments: [] },
          startedAt: 1,
          acceptedAt: 1,
        },
        failure: {
          kind: "crash",
          message: "Claude stopped unexpectedly: boom",
          request: { id: "provider:1", text: "", attachments: [] },
        },
      }),
    ).toEqual({ text: "Claude stopped unexpectedly: boom", retry: false });
  });
});

describe("owningRuntime", () => {
  it("keeps a moved chat's runtime only while its own turn runs", async () => {
    const h = hooks();
    const session = codexSession();
    const runtime = ensureRuntime(session, () => h.value);
    expect(owningRuntime(session.id, true)).toBe(runtime);
    expect(owningRuntime(session.id, false)).toBeUndefined();
    runtime.dispatch({
      type: "send",
      message: message("a"),
    });
    expect(owningRuntime(session.id, false)).toBe(runtime);
    h.turns[0].finish({ status: "completed" });
    await runtimeIdle(runtime);
    expect(owningRuntime(session.id, false)).toBeUndefined();
    expect(owningRuntime("missing", true)).toBeUndefined();
  });
});

describe("retryOptions", () => {
  it("keeps what to send but drops what the first send used up", () => {
    const onSettled = vi.fn();
    const kept = retryOptions({
      intent: "build" as const,
      planBlockId: "plan-1",
      ciContext: "CI failed",
      draftBlockId: "draft-1",
      resendEdited: true,
      onResendRejected: vi.fn(),
      queuedMessageId: "queued-1",
      onSettled,
    });
    expect(kept).toMatchObject({
      intent: "build",
      planBlockId: "plan-1",
      ciContext: "CI failed",
      resendEdited: true,
    });
    expect(kept.onResendRejected).toBeTypeOf("function");
    expect(kept.draftBlockId).toBeUndefined();
    expect(kept.queuedMessageId).toBeUndefined();
    expect(kept.onSettled).toBeUndefined();
  });

  it("sends an edit as a new message once the provider dropped the turn it replaced", () => {
    const kept = retryOptions({ resendEdited: true, onResendRejected: vi.fn(), planBlockId: "p" }, true);
    expect(kept.resendEdited).toBeUndefined();
    expect(kept.onResendRejected).toBeUndefined();
    expect(kept.planBlockId).toBe("p");
  });
});

describe("takeOverMovedQueue", () => {
  it("ends the old turn and holds what it left, follow-ups on their way first", () => {
    const session = codexSession({
      busy: true,
      runtimeBusy: true,
      turnReady: true,
      queuedMessages: [message("q1")],
      sendingQueuedMessageId: "s",
    });
    const next = takeOverMovedQueue(session, [message("s"), message("q1")], true);
    expect(next).toMatchObject({ busy: false, turnReady: false, queueStatus: "paused" });
    expect(next.runtimeBusy).toBeUndefined();
    expect(next.sendingQueuedMessageId).toBeUndefined();
    expect(next.queuedMessages?.map((m) => m.id)).toEqual(["s", "q1"]);
  });

  it("clears the old turn's queue when it left nothing", () => {
    const session = codexSession({ busy: true, queuedMessages: [message("sent")], queueStatus: "active" });
    const next = takeOverMovedQueue(session, [], true);
    expect(next.busy).toBe(false);
    expect(next.queuedMessages).toBeUndefined();
    expect(next.queueStatus).toBeUndefined();
  });

  it("adds behind the new provider's queue in its own order and leaves its turn alone", () => {
    const session = codexSession({
      busy: true,
      // q1 is the copy the chat still shows from the old turn.
      queuedMessages: [message("new-1"), message("q1")],
      sendingQueuedMessageId: "new-steer",
    });
    const next = takeOverMovedQueue(session, [message("s"), message("q1")], false);
    expect(next.busy).toBe(true);
    expect(next.sendingQueuedMessageId).toBe("new-steer");
    expect(next.queuedMessages?.map((m) => m.id)).toEqual(["new-1", "s", "q1"]);
    expect(next.queueStatus).toBe("paused");
    expect(takeOverMovedQueue(session, [], false)).toBe(session);
  });

  it("keeps the edit lock on a row that is still queued, so Resume can't send its old text", () => {
    const session = codexSession({
      busy: true,
      queuedMessages: [message("new-1"), message("q1")],
      editingQueuedMessageId: "new-1",
    });
    expect(takeOverMovedQueue(session, [message("q1")], false).editingQueuedMessageId).toBe("new-1");
    const outgoing = codexSession({ busy: true, queuedMessages: [message("gone")], editingQueuedMessageId: "gone" });
    expect(takeOverMovedQueue(outgoing, [message("q1")], true).editingQueuedMessageId).toBeUndefined();
  });
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { QueuedMessage, Session } from "../model/session";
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
import type { PortTurnResult, RuntimeSnapshot, TurnSink } from "./runtimeTypes";

const message = (id: string, text = id): QueuedMessage => ({
  id,
  text,
  attachments: [],
});

function codexSession(extra: Partial<Session> = {}): Session {
  return { ...newSession("codex", "/project"), ...extra };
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
  it("covers local Codex chats only", () => {
    expect(usesSessionRuntime({ harness: "codex" }, false)).toBe(true);
    expect(usesSessionRuntime({ harness: "codex" }, true)).toBe(false);
    expect(usesSessionRuntime({ harness: "claude" }, false)).toBe(false);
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
});

describe("runtimeNotice", () => {
  it("offers Retry for failures only", () => {
    const base = {
      sessionId: "s",
      revision: 1,
      queue: [],
      queuePaused: false,
      pendingSteers: [],
      steeringIds: [],
      requests: [],
      log: [],
    } satisfies Partial<RuntimeSnapshot>;
    expect(runtimeNotice({ ...base, phase: "idle" })).toBeUndefined();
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
  const snap = (queue: QueuedMessage[], steeringIds: string[] = []) =>
    ({ queue, steeringIds }) as unknown as RuntimeSnapshot;
  const track = () => ({ moved: new Set<string>(), steered: new Set<string>() });

  it("ends the old turn and holds its queue when the switch is not sent yet", () => {
    const session = codexSession({ busy: true, turnReady: true, queuedMessages: [message("q1")] });
    const { session: next, done } = takeOverMovedQueue(session, snap([message("q1")]), track(), true);
    expect(done).toBe(true);
    expect(next).toMatchObject({ busy: false, turnReady: false, queueStatus: "paused" });
    expect(next.queuedMessages?.map((m) => m.id)).toEqual(["q1"]);
  });

  it("hands each message over once and adds a follow-up that missed the old turn later", () => {
    const t = track();
    const session = codexSession({ busy: true, queuedMessages: [message("claude-1")] });
    // The new provider is running: its busy state is left alone.
    const first = takeOverMovedQueue(
      { ...session, sendingQueuedMessageId: "s" },
      snap([message("q1")], ["s"]),
      t,
      false,
    );
    expect(first.done).toBe(false);
    expect(first.session.busy).toBe(true);
    expect(first.session.queuedMessages?.map((m) => m.id)).toEqual(["claude-1", "q1"]);
    expect(first.session.sendingQueuedMessageId).toBe("s");
    // The user sent q1 on the new provider; then the steer misses.
    const sent = { ...first.session, queuedMessages: [message("claude-1")] };
    const later = takeOverMovedQueue(sent, snap([message("s"), message("q1")]), t, false);
    expect(later.done).toBe(true);
    expect(later.session.queuedMessages?.map((m) => m.id)).toEqual(["claude-1", "s"]);
    expect(later.session.sendingQueuedMessageId).toBeUndefined();
    expect(later.session.busy).toBe(true);
  });

  it("leaves the new provider's sending marker alone", () => {
    const session = codexSession({ sendingQueuedMessageId: "claude-steer" });
    const { session: next } = takeOverMovedQueue(session, snap([]), track(), false);
    expect(next).toBe(session);
  });
});

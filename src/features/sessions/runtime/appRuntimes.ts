/**
 * Desktop glue for SessionRuntime: one runtime per local Codex session, its
 * saved state, and the projection of its snapshot onto the `Session` the UI
 * draws. App.tsx supplies the turn pipeline through `AppTurnHooks`; it never
 * decides queue, steer or stop itself for these sessions.
 */
import { report } from "../../../platform/errors/report";
import type { ApprovalDecision, HarnessEvent } from "../../../integrations/harness/core/types";
import type { QueuedMessage, Session } from "../model/session";
import type { UserQuestionReply } from "../model/userQuestion";
import { createSessionRuntime } from "./sessionRuntime";
import {
  BUSY_PHASES,
  type PersistedRuntime,
  type PortTurnResult,
  type RuntimeSnapshot,
  type SessionRuntime,
  type TurnSink,
} from "./runtimeTypes";

/** The App's turn pipeline, read through a ref so closures stay current. */
export type AppTurnHooks = {
  startTurn(sessionId: string, request: QueuedMessage, sink: TurnSink): Promise<PortTurnResult>;
  steerTurn(sessionId: string, message: QueuedMessage): Promise<void>;
  cancelTurn(sessionId: string): Promise<void>;
  killTurn(sessionId: string): Promise<void>;
  respondApproval(sessionId: string, requestId: number, decision: ApprovalDecision): void;
  respondQuestion(sessionId: string, requestId: number, reply: UserQuestionReply): void | Promise<boolean>;
  /** Called synchronously after every runtime change. */
  changed(sessionId: string, snapshot: RuntimeSnapshot, previous: RuntimeSnapshot | undefined): void;
  /** Transcript events for the session (the App's batched reducer). */
  event?(sessionId: string, event: HarnessEvent): void;
  /** Whether the chat still runs its turns on this runtime. */
  canStart?(sessionId: string): boolean;
};

const STORAGE_PREFIX = "monocode.sessionRuntime.v1:";

/** Slot 1 moves Codex onto the runtime; other providers keep the old path
 * until their slot. Remote (host) sessions have their own owner. */
export function usesSessionRuntime(session: Pick<Session, "harness">, remote: boolean): boolean {
  return session.harness === "codex" && !remote;
}

export function loadRuntimeState(sessionId: string): PersistedRuntime | undefined {
  let raw: string | null;
  try {
    raw = localStorage.getItem(STORAGE_PREFIX + sessionId);
  } catch (error) {
    report(error, "sessionRuntime.load");
    return undefined;
  }
  if (!raw) {
    return undefined;
  }
  try {
    const parsed = JSON.parse(raw) as PersistedRuntime;
    if (parsed?.sessionId !== sessionId || !Array.isArray(parsed.queue)) {
      return undefined;
    }
    return parsed;
  } catch (error) {
    report(error, "sessionRuntime.parse");
    return undefined;
  }
}

function withoutLiveFields(message: QueuedMessage): QueuedMessage {
  return {
    ...message,
    attachments: message.attachments.map(({ copyFromPath: _drop, ...rest }) => rest),
  };
}

export function saveRuntimeState(state: PersistedRuntime): void {
  const stored: PersistedRuntime = {
    ...state,
    queue: state.queue.map(withoutLiveFields),
    ...(state.turn ? { turn: { ...state.turn, request: withoutLiveFields(state.turn.request) } } : {}),
    ...(state.failure ? { failure: { ...state.failure, request: withoutLiveFields(state.failure.request) } } : {}),
  };
  try {
    localStorage.setItem(STORAGE_PREFIX + state.sessionId, JSON.stringify(stored));
  } catch (error) {
    report(error, "sessionRuntime.save");
  }
}

export function removeRuntimeState(sessionId: string): void {
  try {
    localStorage.removeItem(STORAGE_PREFIX + sessionId);
  } catch (error) {
    report(error, "sessionRuntime.remove");
  }
}

const runtimes = new Map<string, SessionRuntime>();
const registryListeners = new Set<() => void>();

export function runtimeFor(sessionId: string): SessionRuntime | undefined {
  return runtimes.get(sessionId);
}

/**
 * The runtime that owns the chat's turns now. `eligible` says whether the chat
 * runs on a runtime at all; one left from before a switch to another provider
 * keeps only its own unfinished turn, so Stop and answers reach the new one.
 */
export function owningRuntime(sessionId: string, eligible: boolean): SessionRuntime | undefined {
  const runtime = runtimes.get(sessionId);
  if (!runtime) {
    return undefined;
  }
  return eligible || BUSY_PHASES.has(runtime.snapshot().phase) ? runtime : undefined;
}

/** What a moved chat's old runtime has already handed over or had in flight. */
export type MovedRuntimeTrack = { moved: Set<string>; steered: Set<string> };

/**
 * A chat that moved to another provider takes over from its old runtime once
 * that runtime's own turn is over: queued follow-ups join the chat's queue,
 * held until the user sends them, each once. Follow-ups still on their way to
 * the old turn keep the runtime (`done` false); one that misses comes back
 * here on a later call. While the switch is picked but not yet sent, the old
 * turn's busy state is still on the chat and is cleared here.
 */
export function takeOverMovedQueue(
  session: Session,
  snapshot: RuntimeSnapshot,
  track: MovedRuntimeTrack,
  switchPending: boolean,
): { session: Session; done: boolean } {
  const fresh = snapshot.queue.filter((m) => !track.moved.has(m.id));
  for (const m of fresh) track.moved.add(m.id);
  for (const id of snapshot.steeringIds) track.steered.add(id);
  const done = snapshot.steeringIds.length === 0;
  const patch: Partial<Session> = {};
  if (switchPending) {
    patch.busy = false;
    patch.turnReady = false;
  }
  const sending = session.sendingQueuedMessageId;
  if (switchPending || (sending !== undefined && track.steered.has(sending))) {
    patch.sendingQueuedMessageId = done ? undefined : snapshot.steeringIds[0];
  }
  if (fresh.length) {
    const have = session.queuedMessages ?? [];
    const freshIds = new Set(fresh.map((m) => m.id));
    const haveIds = new Set(have.map((m) => m.id));
    patch.queuedMessages = switchPending
      ? [...fresh, ...have.filter((m) => !freshIds.has(m.id))]
      : [...have, ...fresh.filter((m) => !haveIds.has(m.id))];
    patch.queueStatus = "paused";
    patch.editingQueuedMessageId = undefined;
  }
  const changed = (Object.keys(patch) as (keyof Session)[]).some(
    (key) => session[key] !== patch[key],
  );
  return { session: changed ? { ...session, ...patch } : session, done };
}

type RetryableOptions = {
  onSettled?: unknown;
  draftBlockId?: string;
  queuedMessageId?: string;
  resendEdited?: boolean;
  onResendRejected?: unknown;
};

/**
 * What a failed turn's send options keep for Retry: everything that says what
 * to send (a plan to build, CI context, an edit that replaces the last turn),
 * but not the draft or queue entry the first send used up, nor its caller,
 * who has had its answer. Once the provider has dropped the turn an edit
 * replaces (`rewound`), Retry sends the edit as a new message: editing again
 * would drop the turn before it.
 */
export function retryOptions<T extends RetryableOptions>(options: T, rewound = false): T {
  return {
    ...options,
    onSettled: undefined,
    draftBlockId: undefined,
    queuedMessageId: undefined,
    ...(rewound ? { resendEdited: undefined, onResendRejected: undefined } : {}),
  };
}

/** Notified when a runtime is created or dropped (for React reads). */
export function subscribeRuntimeRegistry(listener: () => void): () => void {
  registryListeners.add(listener);
  return () => registryListeners.delete(listener);
}

function registryChanged(): void {
  for (const listener of [...registryListeners]) {
    listener();
  }
}

/**
 * The session's runtime, created on first use. Restores the state saved
 * before the last quit; without one, a queue restored by the session store
 * is adopted (paused, as the store restores it).
 */
export function ensureRuntime(session: Session, hooks: () => AppTurnHooks): SessionRuntime {
  const existing = runtimes.get(session.id);
  if (existing) {
    return existing;
  }
  const sessionId = session.id;
  const saved = loadRuntimeState(sessionId);
  const restore: PersistedRuntime | undefined =
    saved ??
    (session.queuedMessages?.length
      ? {
          sessionId,
          phase: "idle",
          queue: session.queuedMessages,
          queuePaused: session.queueStatus !== "active",
          holdReason: session.queueStatus !== "active" ? "paused" : undefined,
        }
      : undefined);
  let previous: RuntimeSnapshot | undefined;
  const runtime = createSessionRuntime({
    sessionId,
    restore,
    port: {
      start: (request, sink) => hooks().startTurn(sessionId, request, sink),
      steer: (message) => hooks().steerTurn(sessionId, message),
      cancel: () => hooks().cancelTurn(sessionId),
      kill: () => hooks().killTurn(sessionId),
      respondApproval: (requestId, decision) => hooks().respondApproval(sessionId, requestId, decision),
      respondQuestion: (requestId, reply) => hooks().respondQuestion(sessionId, requestId, reply),
    },
    onEvent: (event) => hooks().event?.(sessionId, event),
    canStart: () => hooks().canStart?.(sessionId) ?? true,
    persist: saveRuntimeState,
    log: (entry) => {
      console.debug(
        `[runtime] ${entry.sessionId.slice(0, 8)} r${entry.revision} ${entry.from} → ${entry.to}: ${entry.reason}`,
      );
    },
  });
  runtimes.set(sessionId, runtime);
  runtime.subscribe((snapshot) => {
    const before = previous;
    previous = snapshot;
    hooks().changed(sessionId, snapshot, before);
  });
  previous = runtime.snapshot();
  registryChanged();
  // Draw the restored state (queue, "Interrupted") before the first change.
  hooks().changed(sessionId, previous, undefined);
  return runtime;
}

/** Drop the runtime (session deleted or closed). Saved state goes too when `forget`. */
export async function disposeRuntime(sessionId: string, forget: boolean): Promise<void> {
  const runtime = runtimes.get(sessionId);
  runtimes.delete(sessionId);
  if (forget) {
    removeRuntimeState(sessionId);
  }
  if (runtime) {
    registryChanged();
    for (const done of [...(idleWaiters.get(runtime) ?? [])]) {
      done();
    }
    await runtime.dispose();
  }
}

const idleWaiters = new Map<SessionRuntime, Set<() => void>>();

/** Resolves once the runtime has no turn in flight, or once it is dropped
 * (a dropped runtime stops listening, so its idle change may never come). */
export function runtimeIdle(runtime: SessionRuntime): Promise<void> {
  return new Promise((resolve) => {
    if (!BUSY_PHASES.has(runtime.snapshot().phase)) {
      resolve();
      return;
    }
    const waiters = idleWaiters.get(runtime) ?? new Set<() => void>();
    idleWaiters.set(runtime, waiters);
    let stop = () => {};
    const done = () => {
      stop();
      waiters.delete(done);
      if (!waiters.size) {
        idleWaiters.delete(runtime);
      }
      resolve();
    };
    waiters.add(done);
    stop = runtime.subscribe((snapshot) => {
      if (!BUSY_PHASES.has(snapshot.phase)) {
        done();
      }
    });
  });
}

/** Test seam. */
export function resetRuntimes(): void {
  runtimes.clear();
  registryChanged();
}

function sameQueue(a: readonly QueuedMessage[] | undefined, b: readonly QueuedMessage[]): boolean {
  const left = a ?? [];
  return left.length === b.length && left.every((message, index) => message === b[index]);
}

/**
 * The runtime's turn and queue fields, written onto the session the UI draws.
 * Returns the same object when nothing visible changed.
 */
export function projectRuntime(session: Session, snapshot: RuntimeSnapshot): Session {
  const busy = BUSY_PHASES.has(snapshot.phase);
  const turnReady = snapshot.phase === "running";
  const queued = snapshot.queue.length > 0;
  const queueStatus = queued ? (snapshot.queuePaused ? "paused" : "active") : undefined;
  const sending = snapshot.steeringIds[0];
  if (
    !!session.busy === busy &&
    !!session.turnReady === turnReady &&
    sameQueue(session.queuedMessages, snapshot.queue) &&
    session.queueStatus === queueStatus &&
    session.editingQueuedMessageId === snapshot.editingId &&
    session.sendingQueuedMessageId === sending
  ) {
    return session;
  }
  return {
    ...session,
    busy,
    turnReady,
    queuedMessages: queued ? [...snapshot.queue] : undefined,
    queueStatus,
    editingQueuedMessageId: snapshot.editingId,
    sendingQueuedMessageId: sending,
  };
}

/** Plain words for the failure notice above the composer, or nothing.
 * A turn cut off by a quit is noted in the transcript instead. */
export function runtimeNotice(snapshot: RuntimeSnapshot): { text: string; retry: boolean } | undefined {
  if (snapshot.phase === "failed" && snapshot.failure) {
    return { text: snapshot.failure.message, retry: true };
  }
  return undefined;
}

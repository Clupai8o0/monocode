/**
 * Desktop glue for SessionRuntime: one runtime per local Codex or Claude
 * session, its saved state, and the projection of its snapshot onto the
 * `Session` the UI draws. App.tsx supplies the turn pipeline through
 * `AppTurnHooks`; it never decides queue, steer or stop itself for these
 * sessions.
 */
import { report } from "../../../platform/errors/report";
import { stopAndWaitForChildExit } from "../../../integrations/harness/core/child";
import type { ApprovalDecision, HarnessEvent } from "../../../integrations/harness/core/types";
import type { QueuedMessage, Session } from "../model/session";
import type { UserQuestionReply } from "../model/userQuestion";
import { isProviderTurn, sameJobs } from "./providerTurns";
import { createSessionRuntime } from "./sessionRuntime";
import {
  BUSY_PHASES,
  type PersistedRuntime,
  type PortSessionHandler,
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
  /** Slot 2: subscribe to provider-started turns and job changes. */
  watchSession?(sessionId: string, handler: PortSessionHandler): () => void;
  /** Slot 2: stop one background job. */
  stopJob?(sessionId: string, id: string): Promise<void>;
  /** Called synchronously after every runtime change. */
  changed(sessionId: string, snapshot: RuntimeSnapshot, previous: RuntimeSnapshot | undefined): void;
  /** Transcript events for the session (the App's batched reducer). */
  event?(sessionId: string, event: HarnessEvent): void;
  /** Whether the chat still runs its turns on this runtime. */
  canStart?(sessionId: string): boolean;
};

const STORAGE_PREFIX = "monocode.sessionRuntime.v1:";

/** Slot 1–2 move Codex and Claude onto the runtime; other providers keep the
 * old path until their slot. Remote (host) sessions have their own owner. */
export function usesSessionRuntime(session: Pick<Session, "harness">, remote: boolean): boolean {
  return (session.harness === "codex" || session.harness === "claude") && !remote;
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

/** Every live runtime, by session id (slot 5: the needs-you model reads them all). */
export function listRuntimes(): ReadonlyMap<string, SessionRuntime> {
  return runtimes;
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

/**
 * What a chat that moved to another provider takes from its old runtime once
 * that runtime's own turn is over: what a quit would keep (`left`: follow-ups
 * not yet confirmed first, then the queue), all held until the user sends it,
 * since one still on its way may have reached the old turn. While the switch
 * is picked but not yet sent (`outgoing`), the chat still shows the old turn
 * and its queue; both are replaced here. Later, the chat's queue is the new
 * provider's, and what is left goes behind it in its own order (a copy the
 * chat still shows from the old turn moves back into that order).
 */
export function takeOverMovedQueue(
  session: Session,
  left: readonly QueuedMessage[],
  outgoing: boolean,
): Session {
  const leftIds = new Set(left.map((m) => m.id));
  const have = session.queuedMessages ?? [];
  const queue = outgoing ? [...left] : [...have.filter((m) => !leftIds.has(m.id)), ...left];
  const sending = session.sendingQueuedMessageId;
  // The open editor keeps its draft; its row stays locked while it is still queued.
  const editing = session.editingQueuedMessageId;
  const stillEditing = editing !== undefined && queue.some((m) => m.id === editing) ? editing : undefined;
  const patch: Partial<Session> = {
    runtimeBusy: undefined,
    ...(outgoing ? { busy: false, turnReady: false, ...(session.jobs ? { jobs: undefined } : {}) } : {}),
    ...(sending !== undefined && (outgoing || leftIds.has(sending))
      ? { sendingQueuedMessageId: undefined }
      : {}),
    ...(outgoing || left.length
      ? {
          queuedMessages: queue.length ? queue : undefined,
          queueStatus: queue.length ? (left.length ? "paused" : session.queueStatus) : undefined,
          editingQueuedMessageId: stillEditing,
        }
      : {}),
  };
  const changed = (Object.keys(patch) as (keyof Session)[]).some((key) =>
    key === "queuedMessages"
      ? !sameQueue(session.queuedMessages, queue)
      : session[key] !== patch[key],
  );
  return changed ? { ...session, ...patch } : session;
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
          // The session store already judged this queue's age.
          savedAt: Date.now(),
        }
      : undefined);
  let previous: RuntimeSnapshot | undefined;
  const initialHooks = hooks();
  const runtime = createSessionRuntime({
    sessionId,
    restore,
    providerLabel: session.harness === "claude" ? "Claude" : "Codex",
    port: {
      start: (request, sink) => hooks().startTurn(sessionId, request, sink),
      steer: (message) => hooks().steerTurn(sessionId, message),
      cancel: () => hooks().cancelTurn(sessionId),
      kill: () => stopAndWaitForChildExit(sessionId, () => hooks().killTurn(sessionId)),
      respondApproval: (requestId, decision) => hooks().respondApproval(sessionId, requestId, decision),
      respondQuestion: (requestId, reply) => hooks().respondQuestion(sessionId, requestId, reply),
      ...(initialHooks.watchSession
        ? { watch: (handler) => hooks().watchSession!(sessionId, handler) }
        : {}),
      ...(initialHooks.stopJob
        ? { stopJob: (id) => hooks().stopJob!(sessionId, id) }
        : {}),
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
  const runtimeBusy = busy || !!snapshot.stopUnconfirmed;
  const turnReady = snapshot.phase === "running";
  const queued = snapshot.queue.length > 0;
  const hasJobs = snapshot.jobs.length > 0;
  const queueStatus = queued ? (snapshot.queuePaused ? "paused" : "active") : undefined;
  const sending = snapshot.steeringIds[0];
  if (
    !!session.busy === busy &&
    !!session.runtimeBusy === runtimeBusy &&
    !!session.turnReady === turnReady &&
    sameQueue(session.queuedMessages, snapshot.queue) &&
    sameJobs(session.jobs, snapshot.jobs) &&
    session.queueStatus === queueStatus &&
    session.editingQueuedMessageId === snapshot.editingId &&
    session.sendingQueuedMessageId === sending
  ) {
    return session;
  }
  return {
    ...session,
    busy,
    runtimeBusy: runtimeBusy || undefined,
    turnReady,
    jobs: hasJobs ? [...snapshot.jobs] : undefined,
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
    return { text: snapshot.failure.message, retry: !isProviderTurn(snapshot.turn) };
  }
  return undefined;
}

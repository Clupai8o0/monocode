import type { QueueHold, QueueHolds } from "../model/queueHolds";
/**
 * SessionRuntime contract (slot 1, Codex chat).
 *
 * One runtime per session, outside React. It is the only owner of a session's
 * turn lifecycle, follow-up queue, steering, stop, and the routing of
 * approval and question answers. React reads snapshots and subscribes.
 *
 * The shape copies the host protocol (`host/engine.ts`): `dispatch(command)`
 * returns a receipt meaning "accepted", not "finished"; reads are snapshots
 * with a revision number that grows on every change.
 *
 * The runtime never talks to a provider directly. A `TurnPort` (the App's turn
 * pipeline in the desktop app, the harness registry in tests) starts, steers,
 * cancels and kills turns. Turn end is decided by the port's `start()` promise,
 * which settles on the provider's own turn-completed signal: no timers guess
 * when a turn is over. The only timer is the stop fallback, and it logs when
 * it fires.
 */
import type {
  HarnessEvent,
  ApprovalDecision,
  ProviderTurnOrigin,
} from "../../../integrations/harness/core/types";
import type { AgentJob, QueuedMessage } from "../model/session";
import type { UserQuestionReply } from "../model/userQuestion";

/**
 * Named turn states.
 *
 * - `idle`: no turn. Sends start a turn at once.
 * - `starting`: the port was asked to start a turn; the provider has not
 *   accepted it yet. Steering waits (see `pendingSteers`).
 * - `running`: the provider accepted the turn (port called `accepted()`, or
 *   a `turn.ready` / `turn.started` event arrived). Steering goes straight in.
 * - `stopping`: Stop was pressed; waiting for the port to settle, or for the
 *   stop fallback to kill the child.
 * - `failed`: the last turn failed (see `failure`). Behaves like idle for
 *   sends; `retry` re-runs the failed request.
 * - `interrupted`: restored after the app quit mid-turn. Behaves like idle.
 */
export type RuntimePhase =
  | "idle"
  | "starting"
  | "running"
  | "stopping"
  | "failed"
  | "interrupted";

/** Phases in which a provider turn is in flight. */
export const BUSY_PHASES: ReadonlySet<RuntimePhase> = new Set([
  "starting",
  "running",
  "stopping",
]);

/** Why the last turn failed, so the chat can say which in plain words. */
export type FailureKind =
  /** The CLI never accepted the turn (spawn error, auth, bad binary). */
  | "start"
  /** The provider refused the turn until its usage window resets. */
  | "limit"
  /** The CLI died or errored after accepting the turn. */
  | "crash";

export type RuntimeFailure = {
  kind: FailureKind;
  /** Plain-language message for the chat, e.g. "Codex stopped unexpectedly: …". */
  message: string;
  /** Raw provider error, for logs. */
  detail?: string;
  /** Epoch ms the usage window resets, for `limit` when known. */
  resetsAt?: number;
  /** The request to run again on `retry`. */
  request: QueuedMessage;
};

/** One in-flight (or last) turn. `seq` grows per turn and never repeats. */
export type RuntimeTurn = {
  seq: number;
  /** The user message that started it. For a provider turn (slot 2) an empty
   * placeholder with id `provider:<seq>`, never sent, retried or queued. */
  request: QueuedMessage;
  /** Slot 2: set when the provider began the turn by itself (a finished job
   * woke it, or a late message ran as its own turn). Unset for sent turns. */
  origin?: ProviderTurnOrigin;
  /** Provider turn id once known (Codex `turn.started`). */
  providerTurnId?: string;
  startedAt: number;
  acceptedAt?: number;
};

/** How the last finished turn ended, shown under the transcript. */
export type TurnEnding =
  | { status: "completed"; at: number }
  | { status: "stopped"; at: number }
  | { status: "failed"; at: number; kind: FailureKind }
  | { status: "interrupted"; at: number; reason: "app-quit" };

/** An approval or question the provider is waiting on. */
export type PendingRequest = {
  kind: "approval" | "question";
  /** The provider's request id (from `approval.requested` / `question.asked`). */
  requestId: number;
  /** Turn it belongs to; answers for an older turn are refused. */
  turnSeq: number;
  /** `pending` until an answer is dispatched; then `answered` (never twice). */
  status: "pending" | "answered";
  /** What the user chose, once answered. */
  decision?: ApprovalDecision;
  reply?: UserQuestionReply;
};

/** A state change with its reason (rule 4: every change is named and logged). */
export type RuntimeLogEntry = {
  at: number;
  revision: number;
  from: RuntimePhase;
  to: RuntimePhase;
  /** Short reason, e.g. "send", "provider accepted", "turn completed",
   * "stop requested", "stop fallback: killed after 1500 ms", "restored after quit". */
  reason: string;
};

/** Read model. Immutable; a new object on every change. */
export type RuntimeSnapshot = {
  sessionId: string;
  /** Grows by one on every change, including queue edits. */
  revision: number;
  phase: RuntimePhase;
  /** A fallback ended the turn, but the child may still be writing. */
  stopUnconfirmed?: boolean;
  /** Set while busy; the last turn after it ends. */
  turn?: RuntimeTurn;
  lastEnding?: TurnEnding;
  failure?: RuntimeFailure;
  /** Waiting follow-ups. Free messages first (send order), then held ones. */
  queue: readonly QueuedMessage[];
  /** Every hold on the queue, by owner (see `queueHolds.ts`). */
  holds: QueueHolds;
  /** Queued (or pending-steer) messages some hold covers (derived from `holds`). */
  heldIds: readonly string[];
  /** True when a queued message is held: the chat shows "Queue paused". */
  queuePaused: boolean;
  /** Why the newest hold happened, for the paused banner. Cleared with the hold. */
  holdReason?: HoldReason;
  /** Queue item being edited; while it is the head, auto-send waits. */
  editingId?: string;
  /** Steers waiting for the starting turn to be accepted, in order. */
  pendingSteers: readonly QueuedMessage[];
  /** Ids of messages a steer RPC is in flight for (for "sending…" UI). */
  steeringIds: readonly string[];
  requests: readonly PendingRequest[];
  /** Slot 2: background jobs the provider still runs. They never make the
   * session busy; the idle park waits for them (adapter `hasLiveWork`). */
  jobs: readonly AgentJob[];
  /** Most recent changes, newest last, at most `RUNTIME_LOG_LIMIT`. */
  log: readonly RuntimeLogEntry[];
};

/** What held the queue: Stop, a failed turn, a quit mid-turn, `queue.pause`,
 * or a move to another session (handoff launch or continue-picker wait). */
export type HoldReason = "stopped" | "failed" | "quit" | "paused" | "moving";

export const RUNTIME_LOG_LIMIT = 50;

/** Stop waits this long for the provider to end the turn, then kills the child. */
export const STOP_KILL_AFTER_MS = 1500;

export type FollowUpMode = "queue" | "steer";

/**
 * Turn-end rules (the runtime applies them in this order when `start()` settles
 * or the stop fallback fires):
 * 1. Drop events and callbacks from that turn from now on.
 * 2. Every open request is cleared (the provider dropped it with the turn).
 * 3. `pendingSteers` move to the FRONT of the queue, in order.
 * 4. Ending: completed → `completed`; stop requested → `stopped`; failed →
 *    `failed` with `failure` (kind `start` if never accepted, `limit` if a
 *    `usage.limited` event came in the turn, else `crash`); `interrupted`
 *    without a stop → `stopped`.
 * 5. Holding: Stop holds every message waiting when it is pressed (queue and
 *    `pendingSteers`); a failure holds every message waiting when the turn
 *    fails; restore after a quit holds the restored queue. Held messages wait
 *    for `queue.resume` or `queue.sendNow`. Messages queued later are not
 *    held by these: they go before the held ones and run normally, so a
 *    Stop or failure never swallows a new send. A user pause and an app hold
 *    (`queue.hold`) cover rows queued later too (`queueHolds.ts`).
 * 6. Pump: if idle-like, the first message that is not held is removed and
 *    started as the next turn, unless it is being edited.
 */
export type RuntimeCommand =
  /**
   * Send a message. Idle-like phases (idle/failed/interrupted): start a turn
   * with it at once (held messages stay held and are not sent; if free
   * messages wait, it joins them and the first goes first). Busy: `queue`
   * adds it before any held message; `steer` joins the running turn (or waits
   * in `pendingSteers` while starting). Stopping: always queued, not held, so
   * it runs as soon as the stop ends. A steer that misses a running turn (the
   * turn ended first) goes to the FRONT of the queue and runs next, once; one
   * cut off by Stop is held. Nothing is ever dropped.
   */
  | { type: "send"; message: QueuedMessage; mode?: FollowUpMode }
  /** Stop the running turn. Idle within `STOP_KILL_AFTER_MS` plus one tick. */
  | { type: "stop" }
  | { type: "queue.edit"; id: string; text: string; attachments?: QueuedMessage["attachments"] }
  | { type: "queue.remove"; id: string }
  /** Move one queued message to `index` (clamped). */
  | { type: "queue.move"; id: string; index: number }
  /** Mark (or clear with `id: undefined`) the message being edited. */
  | { type: "queue.editing"; id?: string }
  /** The user's pause: holds every queued message and any queued later. */
  | { type: "queue.pause" }
  /** The user's Resume: releases the user, Stop, failure and quit holds
   * (never an app hold); if idle-like, the first free message sends at once. */
  | { type: "queue.resume" }
  /** An app operation (handoff launch, continue-picker wait) holds the whole
   * queue, rows added later included, until it releases its own `key`. */
  | { type: "queue.hold"; owner: "handoff" | "continue"; key: string }
  /** Releases only that owner's hold with that key. */
  | { type: "queue.release"; owner: "handoff" | "continue"; key: string }
  /** Lets go of the hold a restart put on the saved queue; if idle-like, the
   * first free message sends at once. */
  | { type: "queue.release"; owner: "quit" }
  /** Send this queued message now: steer it if a turn runs, else start it.
   * Rejected with `held` while a handoff is copying it to another session. */
  | { type: "queue.sendNow"; id: string }
  | { type: "approve"; requestId: number; decision: ApprovalDecision }
  | { type: "answer"; requestId: number; reply: UserQuestionReply }
  /** Re-run the failed request (phase `failed` only). */
  | { type: "retry" }
  /** Slot 2: stop one background job. Rejected with `unknown-job` if it is not
   * listed. The job leaves the list when the provider reports it stopped. */
  | { type: "job.stop"; id: string };

export type RejectReason =
  | "unknown-message"
  | "not-busy"
  | "not-failed"
  | "unknown-request"
  | "already-answered"
  | "unknown-job"
  | "stale-request"
  | "disposed"
  | "held";

/** Accepted means "recorded", not "finished". */
export type RuntimeReceipt =
  | { accepted: true; revision: number }
  | { accepted: false; reason: RejectReason; revision: number };

/** How a provider turn ended, as reported by the port. */
export type PortTurnResult =
  | { status: "completed" }
  /** The provider confirmed an interrupt (after `cancel()`). */
  | { status: "interrupted" }
  | { status: "failed"; error: string };

/** Callbacks the runtime gives the port for one turn. */
export type TurnSink = {
  /** The provider accepted the user turn (phase starting → running). */
  accepted(): void;
  /** Every provider event for this turn, in order. The runtime forwards them
   * to `RuntimeDeps.onEvent` and watches approvals, questions, usage limits
   * and turn ids. Events for a turn the runtime has already settled are dropped. */
  event(event: HarnessEvent): void;
  /** The provider sent its own end-of-turn frame; the port is only finishing
   * its own bookkeeping (checkpoints) before `start()` resolves. From here a
   * Stop never kills the child: its fallback only settles the turn.
   * `providerEnded(false)`: the port sent the provider another message inside
   * this turn (a repair), so the child is working again. Optional. */
  providerEnded?(ended?: boolean): void;
};

/** Thrown by `TurnPort.steer` when no turn can take the steer (it ended,
 * or was not accepted yet). The runtime re-queues the message at the front.
 * Same class the Codex adapter already throws. */
export { TurnNotReadyError } from "../../../integrations/harness/core/types";

/**
 * Provider side of one session. The desktop app implements it with its turn
 * pipeline (prompt preparation, attachments, checkpoints, `sendHarnessTurn`);
 * tests implement it with the harness registry or a scripted fake.
 */
export type TurnPort = {
  /** Start a turn. Resolves when the provider's turn has ended (its own
   * turn-completed / interrupted / failed signal), never on a guess. Rejects
   * like `{status: "failed"}`. Calls `sink.accepted()` once the provider took it. */
  start(request: QueuedMessage, sink: TurnSink): Promise<PortTurnResult>;
  /** Add a message to the running turn. Throws `TurnNotReadyError` when the
   * turn is gone; any other error keeps the message queued with `error` set. */
  steer(message: QueuedMessage): Promise<void>;
  /** Ask the provider to interrupt the running turn (Codex `turn/interrupt`). */
  cancel(): Promise<void>;
  /** Kill the child but keep resume state. Resolve only once it has exited. */
  kill(): Promise<void>;
  respondApproval(requestId: number, decision: ApprovalDecision): void;
  /** A promise resolves `false` when the answer did not reach the provider:
   * the question is open again. */
  respondQuestion(
    requestId: number,
    reply: UserQuestionReply,
  ): void | Promise<boolean>;
  /**
   * Slot 2, optional (Codex has none). Subscribe to turns the provider starts
   * by itself and to job changes. The runtime calls it once at creation and
   * unsubscribes on dispose.
   *
   * Provider-turn rules:
   * - Idle-like phase: becomes `running` at once (log "provider turn: woken by
   *   a finished job" or "provider turn: late follow-up"), with a turn whose
   *   `origin` is set. Sends then queue or steer as for any running turn; Stop
   *   cancels it like any turn.
   * - Busy phase (a sent turn is starting or running): the adapter should not
   *   do this; if it does, the events join the current turn and its end is
   *   ignored (logged).
   * - `turnEnded` applies the turn-end rules (completed / stopped / failed),
   *   then the queue pump. A failed provider turn has no request to retry: it
   *   ends as `failed` with `failure.request` set to the placeholder, and
   *   `retry` is refused with `not-failed`.
   */
  watch?(handler: PortSessionHandler): () => void;
  /** Slot 2, optional: stop one background job. */
  stopJob?(id: string): Promise<void>;
};

/** What the runtime gives `TurnPort.watch`. */
export type PortSessionHandler = {
  turnStarted(origin: ProviderTurnOrigin): TurnSink;
  turnEnded(result: PortTurnResult): void;
  jobs(jobs: readonly AgentJob[]): void;
};

/** What survives a quit. Written on every change. Steers not yet confirmed
 * by the provider are saved at the front of `queue`, so a quit never loses one. */
export type PersistedRuntime = {
  sessionId: string;
  phase: RuntimePhase;
  turn?: RuntimeTurn;
  lastEnding?: TurnEnding;
  failure?: RuntimeFailure;
  queue: QueuedMessage[];
  /** Every hold by owner. Missing in older saves: then `heldIds`. */
  holds?: QueueHold[];
  /** Held message ids. Missing in older saves: then `queuePaused` holds all. */
  heldIds?: string[];
  holdReason?: HoldReason;
  queuePaused: boolean;
  /** When this was saved. Missing in older saves: then the last turn's time. */
  savedAt?: number;
  /** Steers the agent had not confirmed when this was saved (they may have
   * arrived, so a restart leaves them for the user to resend). */
  unconfirmed?: string[];
};

export type RuntimeDeps = {
  sessionId: string;
  port: TurnPort;
  /** Provider events for the transcript (already filtered to the live turn). */
  onEvent?: (event: HarnessEvent) => void;
  /** Called synchronously after each change with the persisted fields. */
  persist?: (state: PersistedRuntime) => void;
  /** Called with each log entry as it is written. */
  log?: (entry: RuntimeLogEntry & { sessionId: string }) => void;
  /** Saved state from a previous run. A busy phase restores as `interrupted`
   * (reason "restored after quit", ending `{status:"interrupted", reason:"app-quit"}`),
   * with the restored queue held. */
  restore?: PersistedRuntime;
  /** Injected clock and timers, for tests. Default `Date.now` / `setTimeout`. */
  now?: () => number;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Provider name for plain-language failure messages, e.g. "Claude". Default "Codex". */
  providerLabel?: string;
  /** False once the chat has moved to a provider this runtime does not run:
   * the queue then waits instead of starting its next turn here. */
  canStart?: () => boolean;
};

export interface SessionRuntime {
  readonly sessionId: string;
  snapshot(): RuntimeSnapshot;
  /** Every message the provider has not confirmed, as a quit keeps them:
   * follow-ups on their way to the turn first, then the queue. */
  unsent(): QueuedMessage[];
  /** Listener runs synchronously after each change. Returns unsubscribe. */
  subscribe(listener: (snapshot: RuntimeSnapshot) => void): () => void;
  dispatch(command: RuntimeCommand): RuntimeReceipt;
  /** Settles once the child a stop fallback killed is gone and no steer is
   * waiting for its answer (at once when neither is pending); rejects when
   * that kill failed. */
  stopped(): Promise<void>;
  /** Stop listening to the port; a running turn is cancelled, and its child
   * killed if it has not ended `STOP_KILL_AFTER_MS` later. Later dispatches
   * are refused with `disposed`. */
  dispose(): Promise<void>;
}

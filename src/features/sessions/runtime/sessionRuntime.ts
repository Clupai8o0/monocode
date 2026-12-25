import type { QueuedMessage } from "../model/session";
import {
  canSendNow,
  coversNew,
  fromLegacy,
  heldIds as heldIdsOf,
  holdOwner,
  isHeld as heldBy,
  legacyReason,
  prune,
  reduceHolds,
  KEPT_QUIT_HOLD,
  STALE_QUEUE_MS,
  type HoldEvent,
  type QueueHolds,
} from "../model/queueHolds";
import type { HarnessEvent } from "../../../integrations/harness/core/types";
import {
  buildFailure,
  isProviderTurn,
  stopProviderJob,
  watchProviderSession,
  type LiveTurn,
} from "./providerTurns";
import {
  BUSY_PHASES,
  RUNTIME_LOG_LIMIT,
  STOP_KILL_AFTER_MS,
  TurnNotReadyError,
  type FollowUpMode,
  type PendingRequest,
  type PersistedRuntime,
  type PortTurnResult,
  type RejectReason,
  type RuntimeCommand,
  type RuntimeDeps,
  type RuntimeReceipt,
  type RuntimeSnapshot,
  type SessionRuntime,
} from "./runtimeTypes";

function detail(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Runs an owner hook; a throw is reported, never allowed to strand a change. */
function guarded(what: string, hook: () => void): void {
  try {
    hook();
  } catch (error) {
    console.error(`[runtime] ${what} failed:`, error);
  }
}

/** Own the data as well as its containers; consumers cannot mutate snapshots. */
function immutable<T>(value: T): T {
  const freeze = (item: unknown): void => {
    if (item && typeof item === "object") {
      Object.values(item).forEach(freeze);
      Object.freeze(item);
    }
  };
  const copy = structuredClone(value);
  freeze(copy);
  return copy;
}

function reportKill(error: unknown): void {
  console.error("[runtime] kill after dispose failed:", error);
}

export function createSessionRuntime(deps: RuntimeDeps): SessionRuntime {
  const now = deps.now ?? Date.now;
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer =
    deps.clearTimer ??
    ((handle) => clearTimeout(handle as ReturnType<typeof setTimeout>));
  const listeners = new Set<(snapshot: RuntimeSnapshot) => void>();
  const notifications: RuntimeSnapshot[] = [];
  let notifying = false;
  const requestHistory = new Map<string, { seq: number; answered: boolean }>();
  // A steer response remains authoritative even after its turn ends. Until all
  // responses arrive, the pump must not let normal follow-ups overtake a miss.
  const steering = new Map<number, QueuedMessage>();
  const frontOrder = new Map<string, number>();
  const pendingOrder = new Map<string, number>();
  let order = 0;
  let flushingSteers = false;
  let disposed = false;
  let disposal: Promise<void> | undefined;
  // Outstanding stop fallbacks, for `stopped()` and handoff eligibility.
  let killing: { promise: Promise<void>; failed: boolean } | undefined;
  // Called once no steer is waiting for its answer.
  let steerWaiters: (() => void)[] = [];
  function steersSettled(): Promise<void> {
    return steering.size === 0
      ? Promise.resolve()
      : new Promise((done) => steerWaiters.push(done));
  }
  let active: LiveTurn | undefined;
  const restoredQueue = deps.restore?.queue ?? [];
  let state: RuntimeSnapshot = immutable({
    sessionId: deps.sessionId,
    revision: 0,
    phase: deps.restore?.phase ?? "idle",
    turn: deps.restore?.turn,
    lastEnding: deps.restore?.lastEnding,
    failure: deps.restore?.failure,
    queue: restoredQueue,
    // App holds died with the app: they come back as quit holds. Older saves
    // have only ids (or only the flag, which held the whole queue).
    holds: reduceHolds(
      deps.restore?.holds ??
        fromLegacy(
          deps.restore?.heldIds ??
            (deps.restore?.queuePaused ? restoredQueue.map((m) => m.id) : []),
          deps.restore?.holdReason,
        ),
      { type: "restore" },
    ),
    heldIds: [],
    holdReason: undefined,
    queuePaused: false,
    pendingSteers: [],
    steeringIds: [],
    requests: [],
    jobs: [],
    log: [],
  });
  let seq = state.turn?.seq ?? 0;

  function change(
    patch: Partial<RuntimeSnapshot>,
    reason: string,
    effect?: () => void,
  ): void {
    if (disposed) return;
    const revision = state.revision + 1;
    const entry = {
      at: now(),
      revision,
      from: state.phase,
      to: patch.phase ?? state.phase,
      reason,
    };
    const next = { ...state, ...patch };
    // Hold marks live only as long as their message waits.
    const waiting = [...next.queue, ...next.pendingSteers].map((m) => m.id);
    const holds = prune(next.holds, waiting);
    // In queue order, so a saved hold reads like the queue.
    const held = new Set(heldIdsOf(holds));
    const heldIds = waiting.filter((id) => held.has(id));
    const queueIds = next.queue.map((m) => m.id);
    const owner = holdOwner(holds, queueIds);
    state = immutable({
      ...next,
      stopUnconfirmed: !!killing,
      holds,
      heldIds,
      holdReason: owner ? legacyReason(owner) : undefined,
      queuePaused: owner !== undefined,
      revision,
      log: [...state.log, entry].slice(-RUNTIME_LOG_LIMIT),
    });
    const published = state;
    notifications.push(published);
    const nested = notifying;
    notifying = true;
    try {
      guarded("persist", () => deps.persist?.(persisted(published)));
      guarded("log", () => deps.log?.({ ...entry, sessionId: deps.sessionId }));
      effect?.();
      if (!nested) {
        while (notifications.length && !disposed) {
          const snapshot = notifications.shift()!;
          for (const listener of [...listeners]) {
            if (disposed) break;
            if (listeners.has(listener)) listener(snapshot);
          }
        }
      }
    } finally {
      if (!nested) notifying = false;
    }
  }

  /** What a quit keeps. Steers not yet confirmed are saved at the front, so a
   * quit never loses one (restore holds them for the user to resend). */
  function persisted(snapshot: RuntimeSnapshot): PersistedRuntime {
    const {
      sessionId,
      phase,
      turn,
      lastEnding,
      failure,
      holds,
      heldIds,
      holdReason,
    } = snapshot;
    const unconfirmed = [...steering.values(), ...snapshot.pendingSteers];
    const ids = new Set(unconfirmed.map((m) => m.id));
    return structuredClone({
      sessionId,
      phase,
      turn,
      lastEnding,
      failure,
      queue: [
        ...unconfirmed,
        ...snapshot.queue.filter((m) => !ids.has(m.id)),
      ],
      holds: holds.map((hold) => ({ ...hold, ids: [...hold.ids] })),
      heldIds: [...heldIds],
      holdReason,
      queuePaused: snapshot.queuePaused,
      savedAt: now(),
      unconfirmed: [...ids],
    });
  }

  function isHeld(message: QueuedMessage): boolean {
    return heldBy(state.holds, message.id);
  }

  function holding(holds: QueueHolds, ...events: HoldEvent[]): QueueHolds {
    return events.reduce(reduceHolds, holds);
  }

  /** A new follow-up goes after every free message and before the held ones
   * behind them, so free messages keep send order and held ones wait. While
   * a user pause or app hold covers new rows, it is held too and goes last. */
  function enqueue(message: QueuedMessage): Partial<RuntimeSnapshot> {
    const queue = [...state.queue];
    if (coversNew(state.holds)) {
      queue.push(message);
      return {
        queue,
        holds: holding(state.holds, { type: "added", id: message.id }),
      };
    }
    let at = queue.length;
    while (at > 0 && isHeld(queue[at - 1])) at--;
    queue.splice(at, 0, message);
    return { queue };
  }

  function live(turn: LiveTurn): boolean {
    return !disposed && active === turn;
  }

  function logOnly(reason: string): void {
    if (disposed) return;
    guarded("log", () =>
      deps.log?.({
        at: now(),
        revision: state.revision,
        from: state.phase,
        to: state.phase,
        reason,
        sessionId: deps.sessionId,
      }),
    );
  }

  function logError(turn: LiveTurn, reason: string): void {
    if (disposed) return;
    if (live(turn)) change({}, reason);
    else logOnly(reason);
  }

  function prepend(messages: readonly QueuedMessage[]): QueuedMessage[] {
    return [...messages, ...state.queue].sort(
      (a, b) =>
        (frontOrder.get(a.id) ?? Infinity) - (frontOrder.get(b.id) ?? Infinity),
    );
  }

  /** Starts the first message that is not held, unless it is being edited. */
  function pump(): void {
    if (disposed || active || steering.size || deps.canStart?.() === false) return;
    const head = state.queue.find((m) => !isHeld(m));
    if (!head || head.id === state.editingId) return;
    begin(
      head,
      "queue head",
      state.queue.filter((m) => m !== head),
    );
  }

  function settle(
    turn: LiveTurn,
    result: PortTurnResult,
    reason?: string,
  ): void {
    if (!live(turn)) return;
    active = undefined;
    if (turn.timer !== undefined) clearTimer(turn.timer);
    for (const message of state.pendingSteers) {
      frontOrder.set(message.id, pendingOrder.get(message.id)!);
      pendingOrder.delete(message.id);
    }
    const failure =
      !turn.stopping && result.status === "failed"
        ? buildFailure(
            turn,
            state.turn!.request,
            deps.providerLabel,
            result.error,
          )
        : undefined;
    turn.failed = failure !== undefined;
    // A failure holds everything that waited for the failed turn; a stop
    // already held the queue when it was pressed. Steers that never reached
    // the turn are held in both cases. Later sends stay free and go first.
    const holds = failure
      ? holding(state.holds, {
          type: "hold",
          owner: "failure",
          ids: [...state.pendingSteers, ...state.queue].map((m) => m.id),
        })
      : turn.stopping
        ? holding(state.holds, {
            type: "hold",
            owner: "stop",
            ids: state.pendingSteers.map((m) => m.id),
          })
        : state.holds;
    // A steer the turn never took joins a hold that covers new rows (a
    // waiting move), so it is not started here before the move.
    const covered = coversNew(holds)
      ? holding(
          holds,
          ...state.pendingSteers.map((m) => ({ type: "added" as const, id: m.id })),
        )
      : holds;
    const prepended = prepend(state.pendingSteers);
    const queue = [
      ...prepended.filter((m) => !heldBy(covered, m.id)),
      ...prepended.filter((m) => heldBy(covered, m.id)),
    ];
    const status =
      turn.stopping || result.status === "interrupted"
        ? "stopped"
        : failure
          ? "failed"
          : "completed";
    // A later clean turn supersedes a failed confirmation, never a pending kill.
    if (status === "completed" && killing?.failed) killing = undefined;
    change(
      {
        phase: failure ? "failed" : "idle",
        queue,
        holds: covered,
        pendingSteers: [],
        requests: [],
        failure,
        lastEnding: failure
          ? { status: "failed", at: now(), kind: failure.kind }
          : { status: status as "completed" | "stopped", at: now() },
      },
      reason ?? (failure ? `turn failed: ${failure.kind}` : `turn ${status}`),
    );
    pump();
  }

  function steer(turn: LiveTurn, message: QueuedMessage, rank: number): void {
    steering.set(rank, message);
    const finish = (error?: { value: unknown }) => {
      steering.delete(rank);
      // Wake waiters after this steer's requeue below has landed.
      const wake = () => {
        if (steering.size > 0) return;
        const waiters = steerWaiters;
        steerWaiters = [];
        for (const done of waiters) done();
      };
      if (disposed) {
        wake();
        return;
      }
      const patch: Partial<RuntimeSnapshot> = {
        steeringIds: [...steering.values()].map((m) => m.id),
      };
      let reason = "steer accepted";
      if (error) {
        frontOrder.set(message.id, rank);
        const missed = error.value instanceof TurnNotReadyError;
        patch.queue = prepend([
          { ...message, ...(missed ? {} : { error: detail(error.value) }) },
        ]);
        // A steer that missed a running turn runs next; one cut off by Stop
        // or a failure, or refused with an error, waits for the user.
        if (!missed || turn.stopping || turn.failed) {
          patch.holds = holding(state.holds, {
            type: "hold",
            owner: turn.stopping ? "stop" : "failure",
            ids: [message.id],
          });
        }
        // Retry can release a failure, but a waiting move still owns the row.
        if (coversNew(state.holds)) {
          patch.holds = holding(patch.holds ?? state.holds, {
            type: "added",
            id: message.id,
          });
        }
        reason = missed
          ? "steer missed turn: queued at front"
          : `steer failed: ${detail(error.value)}`;
      }
      change(patch, reason);
      pump();
      wake();
    };
    change(
      {
        steeringIds: [...steering.values()].map((m) => m.id),
        pendingSteers: state.pendingSteers.filter((m) => m.id !== message.id),
      },
      "steer requested",
      () => {
        if (!live(turn) || turn.stopping) {
          finish({ value: new TurnNotReadyError("turn stopped before steer") });
          return;
        }
        try {
          void deps.port.steer(message).then(
            () => finish(),
            (value: unknown) => finish({ value }),
          );
        } catch (value) {
          finish({ value });
        }
      },
    );
    // Do not guard finish with live(turn): a late rejection still owns this message.
  }

  function flushSteers(turn: LiveTurn): void {
    if (flushingSteers) return;
    flushingSteers = true;
    try {
      while (live(turn) && !turn.stopping && state.pendingSteers.length) {
        const message = state.pendingSteers[0];
        const rank = pendingOrder.get(message.id)!;
        pendingOrder.delete(message.id);
        steer(turn, message, rank);
      }
    } finally {
      flushingSteers = false;
    }
  }

  function accept(turn: LiveTurn): void {
    if (!live(turn) || turn.accepted) return;
    turn.accepted = true;
    change(
      {
        phase: turn.stopping ? "stopping" : "running",
        turn: { ...state.turn!, acceptedAt: now() },
      },
      "provider accepted",
    );
    flushSteers(turn);
  }

  function event(turn: LiveTurn, event: HarnessEvent): void {
    if (!live(turn)) return;
    if (event.type === "turn.ready" || event.type === "turn.started")
      accept(turn);
    if (!live(turn)) return;
    if (event.type === "turn.started") {
      change(
        { turn: { ...state.turn!, providerTurnId: event.providerTurnId } },
        "provider turn id",
      );
    } else if (event.type === "usage.limited") {
      turn.limited = true;
      turn.resetsAt = event.resetsAt;
    } else if (
      event.type === "approval.requested" ||
      event.type === "question.asked"
    ) {
      const kind =
        event.type === "approval.requested" ? "approval" : "question";
      const key = `${kind}:${event.requestId}`;
      // Replayed requests must not permit a second provider response.
      if (requestHistory.get(key)?.seq !== turn.seq) {
        requestHistory.set(key, { seq: turn.seq, answered: false });
        change(
          {
            requests: [
              ...state.requests,
              {
                kind,
                requestId: event.requestId,
                turnSeq: turn.seq,
                status: "pending",
              },
            ],
          },
          `${kind} requested`,
        );
      }
    } else if (
      event.type === "approval.resolved" ||
      event.type === "question.resolved"
    ) {
      const kind = event.type === "approval.resolved" ? "approval" : "question";
      requestHistory.set(`${kind}:${event.requestId}`, {
        seq: turn.seq,
        answered: true,
      });
      change(
        {
          requests: state.requests.filter(
            (r) => r.kind !== kind || r.requestId !== event.requestId,
          ),
        },
        `${kind} resolved`,
      );
    }
    if (live(turn)) deps.onEvent?.(event);
  }

  function activate(turn: LiveTurn): void {
    active = turn;
    // Answers are checked against the live turn; older history is never read.
    for (const [key, entry] of requestHistory)
      if (entry.seq < turn.seq - 1) requestHistory.delete(key);
  }

  function begin(
    request: QueuedMessage,
    reason: string,
    queue = state.queue,
  ): void {
    const clean = { ...request, error: undefined };
    const turn: LiveTurn = {
      seq: ++seq,
      accepted: false,
      stopping: false,
      limited: false,
      ended: false,
      failed: false,
    };
    activate(turn);
    frontOrder.delete(request.id);
    change(
      {
        phase: "starting",
        turn: { seq, request: clean, startedAt: now() },
        failure: undefined,
        queue,
        // The first turn after a restart ends the hold the restart put on the
        // saved follow-ups: they go on after it, in order.
        holds: holding(state.holds, { type: "release", owner: "quit" }),
        editingId: state.editingId === request.id ? undefined : state.editingId,
        requests: [],
      },
      reason,
      () => {
        if (!live(turn)) return;
        try {
          void deps.port
            .start(immutable(clean), {
              accepted: () => accept(turn),
              event: (e) => event(turn, e),
              providerEnded: (ended = true) => {
                turn.providerEnded = ended;
              },
            })
            .then(
              (result) => {
                turn.ended = true;
                settle(turn, result);
              },
              (error: unknown) => {
                turn.ended = true;
                settle(turn, { status: "failed", error: detail(error) });
              },
            );
        } catch (error) {
          turn.ended = true;
          settle(turn, { status: "failed", error: detail(error) });
        }
      },
    );
  }

  function send(message: QueuedMessage, mode: FollowUpMode | "sendNow" = "queue"): void {
    const owned = immutable(message);
    if (active) {
      // A restricted message needs its own checked turn, even on Send now.
      if (mode !== "queue" && !active.stopping && !owned.habitTurn) {
        const rank = ++order;
        if (
          state.phase === "starting" ||
          state.pendingSteers.length ||
          flushingSteers
        ) {
          pendingOrder.set(owned.id, rank);
          change(
            { pendingSteers: [...state.pendingSteers, owned] },
            "steer waiting for acceptance",
          );
          if (active?.accepted) flushSteers(active);
        } else steer(active, owned, rank);
      } else if (mode === "sendNow") {
        // Keep the selected row first even when settlement sorts missed steers.
        frontOrder.set(owned.id, 0);
        change(
          {
            queue: [owned, ...state.queue],
            holds: holding(state.holds, { type: "added", id: owned.id }),
          },
          "queued to send next",
        );
      } else change(enqueue(owned), "message queued");
    } else if (
      steering.size ||
      coversNew(state.holds) ||
      state.queue.some((m) => !isHeld(m))
    ) {
      // Free messages wait their turn; a held queue never blocks a send,
      // except an app hold, which takes the send with the rest.
      change(enqueue(owned), "message queued");
      pump();
    } else begin(owned, "send");
  }

  function answer(
    command: Extract<RuntimeCommand, { type: "approve" | "answer" }>,
  ): RejectReason | undefined {
    const kind = command.type === "approve" ? "approval" : "question";
    const history = requestHistory.get(`${kind}:${command.requestId}`);
    if (!history) return "unknown-request";
    // A stopping turn's requests were cancelled with it.
    if (!active || history.seq !== active.seq || active.stopping)
      return "stale-request";
    if (history.answered) return "already-answered";
    history.answered = true;
    const requests = state.requests.map((r): PendingRequest =>
      r.kind === kind && r.requestId === command.requestId
        ? {
            ...r,
            status: "answered",
            ...(command.type === "approve"
              ? { decision: command.decision }
              : { reply: command.reply }),
          }
        : r,
    );
    change({ requests }, `${kind} answered`);
    const turn = active;
    try {
      if (command.type === "approve")
        deps.port.respondApproval(command.requestId, command.decision);
      else {
        const delivered = deps.port.respondQuestion(
          command.requestId,
          command.reply,
        );
        const reopen = (why: string) =>
          reopenQuestion(turn, history, command.requestId, why);
        if (delivered)
          void delivered.then(
            (ok) => ok || reopen("not delivered"),
            (error: unknown) => reopen(detail(error)),
          );
      }
    } catch (error) {
      change({}, `${kind} response failed: ${detail(error)}`);
    }
    return undefined;
  }

  /** An answer that never reached the provider: its turn may take another. */
  function reopenQuestion(
    turn: LiveTurn,
    history: { answered: boolean },
    requestId: number,
    why: string,
  ): void {
    if (!live(turn) || turn.stopping) return;
    history.answered = false;
    const requests = state.requests.map((r): PendingRequest =>
      r.kind === "question" && r.requestId === requestId
        ? {
            kind: r.kind,
            requestId: r.requestId,
            turnSeq: r.turnSeq,
            status: "pending",
          }
        : r,
    );
    change({ requests }, `question answer failed (${why}); open again`);
  }

  function execute(command: RuntimeCommand): RejectReason | undefined {
    switch (command.type) {
      case "send":
        send(command.message, command.mode);
        break;
      case "retry":
        if (
          state.phase !== "failed" ||
          !state.failure ||
          isProviderTurn(state.turn)
        )
          return "not-failed";
        begin(state.failure.request, "retry");
        break;
      case "job.stop":
        return stopProviderJob(state.jobs, deps.port, command.id);
      case "stop": {
        const turn = active;
        if (!turn) return "not-busy";
        if (turn.stopping) break;
        turn.stopping = true;
        // Stop holds what waits now; anything sent while stopping runs next.
        change(
          {
            phase: "stopping",
            holds: holding(state.holds, {
              type: "hold",
              owner: "stop",
              ids: [...state.queue, ...state.pendingSteers].map((m) => m.id),
            }),
          },
          "stop requested",
        );
        turn.timer = setTimer(() => {
          if (!live(turn)) return;
          // The provider already ended its turn; only the port's bookkeeping
          // is slow. Killing would take its background jobs down with it.
          if (turn.providerEnded) {
            settle(
              turn,
              { status: "interrupted" },
              "stop fallback: provider ended, port still finishing",
            );
            return;
          }
          // The turn settles now, but the child is only gone once the kill
          // lands: `stopped()` waits for it (a continuation must not start a
          // second agent beside one that may still be writing).
          const kill = new Promise<void>((resolve, reject) => {
            try {
              deps.port.kill().then(resolve, reject);
            } catch (error) {
              reject(error);
            }
          });
          // The runtime can already accept another turn. A second stop
          // must not release the checkout before both children have exited.
          const promise = killing
            ? Promise.allSettled([killing.promise, kill]).then((results) => {
                for (const result of results) {
                  if (result.status === "rejected") throw result.reason;
                }
              })
            : kill;
          const confirmation = { promise, failed: false };
          killing = confirmation;
          promise.then(
            () => {
              if (killing !== confirmation) return;
              killing = undefined;
              change({}, "stop confirmed");
            },
            (error: unknown) => {
              confirmation.failed = true;
              logError(turn, `stop kill failed: ${detail(error)}`);
            },
          );
          settle(
            turn,
            { status: "interrupted" },
            "stop fallback: killed after 1500 ms",
          );
        }, STOP_KILL_AFTER_MS);
        try {
          void deps.port
            .cancel()
            .catch((error: unknown) =>
              logError(turn, `stop cancel failed: ${detail(error)}`),
            );
        } catch (error) {
          logError(turn, `stop cancel failed: ${detail(error)}`);
        }
        break;
      }
      case "approve":
      case "answer":
        return answer(command);
      case "queue.pause":
        change(
          {
            holds: holding(state.holds, {
              type: "hold",
              owner: "user",
              ids: state.queue.map((m) => m.id),
            }),
          },
          "queue paused",
        );
        break;
      case "queue.resume":
        change({ holds: holding(state.holds, { type: "resume" }) }, "queue resumed");
        pump();
        break;
      case "queue.hold":
        change(
          {
            holds: holding(state.holds, {
              type: "hold",
              owner: command.owner,
              key: command.key,
              ids: state.queue.map((m) => m.id),
            }),
          },
          `queue held: ${command.owner}`,
        );
        break;
      case "queue.release":
        change(
          {
            holds: holding(state.holds, {
              type: "release",
              owner: command.owner,
              key: "key" in command ? command.key : undefined,
            }),
          },
          `queue released: ${command.owner}`,
        );
        pump();
        break;
      case "queue.editing":
        change({ editingId: command.id }, "queue editing changed");
        pump();
        break;
      default: {
        const index = state.queue.findIndex((m) => m.id === command.id);
        if (index < 0) return "unknown-message";
        if (command.type === "queue.sendNow" && !canSendNow(state.holds, command.id))
          return "held";
        const queue = [...state.queue];
        const message = queue[index];
        if (command.type === "queue.edit") {
          queue[index] = {
            ...message,
            text: command.text,
            attachments: command.attachments ?? message.attachments,
            error: undefined,
          };
          change({ queue }, "queue message edited");
        } else if (command.type === "queue.move") {
          queue.splice(index, 1);
          queue.splice(
            Math.max(0, Math.min(queue.length, command.index)),
            0,
            message,
          );
          frontOrder.clear();
          change({ queue }, "queue message moved");
        } else {
          queue.splice(index, 1);
          frontOrder.delete(message.id);
          change(
            {
              queue,
              editingId:
                state.editingId === message.id ? undefined : state.editingId,
            },
            command.type === "queue.remove"
              ? "queue message removed"
              : "queue send now",
          );
          if (command.type === "queue.sendNow") {
            if (active) send(message, "sendNow");
            else begin(message, "queue send now");
          }
        }
        pump();
      }
    }
    return undefined;
  }

  if (BUSY_PHASES.has(state.phase)) {
    change(
      {
        phase: "interrupted",
        lastEnding: { status: "interrupted", at: now(), reason: "app-quit" },
        holds: holding(state.holds, {
          type: "hold",
          owner: "quit",
          ids: state.queue.map((m) => m.id),
        }),
      },
      "restored after quit",
    );
  } else if (deps.restore && state.queue.length) {
    // Even an idle save may contain a steer whose acknowledgement was pending.
    // Rows a saved hold already covers keep it; the rest join the newest
    // saved hold (its reason stays on screen), or a quit hold.
    const free = state.queue.filter((m) => !isHeld(m)).map((m) => m.id);
    const owner = holdOwner(
      state.holds,
      state.queue.map((m) => m.id),
    );
    const saved = owner
      ? [...state.holds]
          .filter((h) => h.owner === owner)
          .sort((a, b) => b.seq - a.seq)[0]
      : undefined;
    change(
      {
        holds: holding(state.holds, {
          type: "hold",
          owner: saved?.owner ?? "quit",
          // The kept hold is only for what an earlier restart must not
          // send; newer rows go on with Continue.
          key: saved?.key === KEPT_QUIT_HOLD ? undefined : saved?.key,
          ids: free,
        }),
      },
      "restored held queue",
    );
  }

  // What a restart must not send by itself: a steer the agent never confirmed
  // (it may have arrived), and a queue nobody touched for a day.
  if (deps.restore && state.queue.length) {
    const savedAt =
      deps.restore.savedAt ??
      deps.restore.lastEnding?.at ??
      deps.restore.turn?.startedAt;
    const stale = savedAt === undefined || now() - savedAt > STALE_QUEUE_MS;
    const waiting = new Set(state.queue.map((m) => m.id));
    const kept = stale
      ? [...waiting]
      : (deps.restore.unconfirmed ?? []).filter((id) => waiting.has(id));
    if (kept.length) {
      change(
        {
          holds: holding(state.holds, {
            type: "hold",
            owner: "quit",
            key: KEPT_QUIT_HOLD,
            ids: kept,
          }),
        },
        stale ? "restored an old queue" : "restored unconfirmed steers",
      );
    }
  }

  let unwatch = watchProviderSession({
    port: deps.port,
    isDisposed: () => disposed,
    now,
    nextSeq: () => ++seq,
    snapshot: () => state,
    active: () => active,
    activate,
    onEvent: event,
    settle: (turn, result) => settle(turn, result),
    change: (patch, reason) => change(patch, reason),
    logIgnored: logOnly,
  });

  return {
    sessionId: deps.sessionId,
    snapshot: () => state,
    unsent: () => persisted(state).queue,
    async stopped() {
      // Another stop can replace the confirmation while we wait for a kill
      // or for a pending steer to come back as a queued row.
      while (killing || steering.size > 0) {
        const confirmation = killing;
        try {
          await (confirmation?.promise ?? steersSettled());
        } catch (error) {
          // A replacement waits for both kills and carries this failure forward.
          if (!killing || killing === confirmation) throw error;
        }
      }
    },
    subscribe(listener) {
      if (!disposed) listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    dispatch(command): RuntimeReceipt {
      const reason = disposed ? "disposed" : execute(command);
      return reason
        ? { accepted: false, reason, revision: state.revision }
        : { accepted: true, revision: state.revision };
    },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      if (unwatch) {
        const stop = unwatch;
        unwatch = undefined;
        guarded("unwatch", stop);
      }
      listeners.clear();
      notifications.length = 0;
      const turn = active;
      active = undefined;
      if (turn?.timer !== undefined) clearTimer(turn.timer);
      // A stop already asked; otherwise ask now. Either way the child is
      // killed if the turn has not ended in time, so a hung provider never
      // blocks the session's next runtime.
      if (turn)
        setTimer(() => {
          if (turn.ended || turn.providerEnded) return;
          try {
            void deps.port.kill().catch(reportKill);
          } catch (error) {
            reportKill(error);
          }
        }, STOP_KILL_AFTER_MS);
      disposal = !turn
        ? Promise.resolve()
        : Promise.resolve().then(() =>
            turn.stopping ? undefined : deps.port.cancel(),
          );
      return disposal;
    },
  };
}

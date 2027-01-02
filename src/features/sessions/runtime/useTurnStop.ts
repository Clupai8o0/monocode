import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type RefObject,
  type SetStateAction,
} from "react";
import { updateSessionState } from "../../../app/model/sessionState";
import {
  cancelHarnessTurn,
  stopHarnessSession,
  stopStreaming,
} from "../../../integrations/harness";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { nudgeWatchedFiles } from "../../files/model/fileWatch";
import { endPrWatch } from "../../prWatch/hooks/usePrWatch";
import { isMonoSession } from "../../monos/model/mono";
import { orchestrator } from "../../orchestration/model/orchestration";
import { finishSessionTurn, notifyReviewChanged } from "../model/checkpoint";
import {
  buildDeterministicHandoff,
  completeHandoff,
  isPreparingHandoff,
  pendingComposerSwitch,
  sessionChildHarnesses,
} from "../model/handoff";
import { KEPT_QUIT_HOLD } from "../model/queueHolds";
import { sessionWorkCwd, type Session } from "../model/session";
import type { HandbackMeta } from "../model/sessionHandback";
import { keepResetLookup, leaveLimitForPickedAgent } from "../model/usageLimit";
import {
  disposeRuntime,
  monoQueueGoesOn,
  retireRuntime,
  runtimeFor,
  runtimeIdle,
  takeOverMovedQueue,
  usesSessionRuntime,
} from "./appRuntimes";
import { elsewhereActions } from "../owner/chatWrite";
import { chatRuntime, runsElsewhere } from "./chatTurns";

type UseLocalTurnCancelArgs = {
  sessionsRef: RefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  turnGen: RefObject<Map<string, number>>;
  flushHarnessEvents: () => void;
  movingChats: RefObject<Set<string>>;
  postHandbackRef: RefObject<
    (worker: Session, outcome?: HandbackMeta["outcome"]) => void
  >;
  late: () => {
    nudgeWorkspace: (cwd?: string) => void;
  };
};

export function useLocalTurnCancel(args: UseLocalTurnCancelArgs) {
  const {
    sessionsRef,
    setSessions,
    turnGen,
    flushHarnessEvents,
    movingChats,
    postHandbackRef,
    late,
  } = args;

  /** End the session's turn: ignore its later output, interrupt the
   * provider, record the checkpoint, and mark the transcript stopped.
   * `kill` also stops the child (the old path); the runtime kills only as
   * its stop fallback. `killed`: the runtime kills this agent right after
   * the interrupt, and the checkpoint waits for that kill. */
  // A chat without a runtime: its cancellation still under way, by session.
  const localCancels = useRef(new Map<string, Promise<void>>());
  const cancelLocalTurn = useCallback(
    (sessionId: string, kill: boolean, killed?: Promise<void>) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      turnGen.current.set(sessionId, (turnGen.current.get(sessionId) ?? 0) + 1);
      flushHarnessEvents();
      const cancelling = Promise.all(
        (session ? sessionChildHarnesses(session) : []).map(async (id) => {
          try {
            await cancelHarnessTurn(id, sessionId);
          } finally {
            if (kill) await stopHarnessSession(id, sessionId);
          }
        }),
      );
      const checkpointFinished = session
        ? finishSessionTurn(sessionId, sessionWorkCwd(session), {
            after: (killed ?? cancelling).catch(() => undefined),
          })
        : Promise.resolve();
      void cancelling.catch(console.error);
      // The new generation drops the turn's own finish, so a started
      // session hands back here, from the transcript as it stopped.
      const ended = sessionsRef.current.find((s) => s.id === sessionId);
      if (ended?.startedBy && !movingChats.current.has(sessionId)) {
        postHandbackRef.current(ended, "stopped");
      }
      setSessions((prev) =>
        prev.map((s) => {
          if (s.id !== sessionId) return s;
          const stopped = stopStreaming(s);
          const completed = isPreparingHandoff(stopped)
            ? completeHandoff(stopped, buildDeterministicHandoff(stopped))
            : stopped;
          const ready = { ...completed, worktreePreparing: undefined };
          // A runtime owns busy and the queue: the chat stays busy until the
          // turn has really ended, so a send right after Stop is not mistaken
          // for one into an idle chat.
          if (chatRuntime(sessionId, s)) {
            return { ...ready, busy: s.busy, turnReady: s.turnReady };
          }
          if (!ready.queuedMessages?.length) {
            return ready;
          }
          // The user's Stop outlasts a limit that already shows: a switch of
          // account must not send what this Stop paused. The app's own stop
          // for a move is not the user's.
          const held: Session = { ...ready, queueStatus: "paused", queueStopped: true };
          return ready.usageLimit && !movingChats.current.has(sessionId)
            ? { ...held, usageLimit: keepResetLookup(ready.usageLimit, { ...ready.usageLimit, queueWasPaused: true }) }
            : held;
        }),
      );
      if (session) {
        notifyReviewChanged(sessionId);
        late().nudgeWorkspace(sessionWorkCwd(session));
        notifyGitChanged({ cwd: sessionWorkCwd(session) });
        nudgeWatchedFiles();
        window.setTimeout(() => nudgeWatchedFiles(), 150);
      } else {
        notifyReviewChanged(sessionId);
      }
      const done = Promise.all([cancelling, checkpointFinished]);
      // A continuation waits for this before starting the next agent; a
      // failed cancel stays a failure, so it asks before starting.
      const settled = done.then(() => undefined);
      localCancels.current.set(sessionId, settled);
      const forget = () => {
        if (localCancels.current.get(sessionId) === settled) {
          localCancels.current.delete(sessionId);
        }
      };
      settled.then(forget, forget);
      // The runtime sends its kill once the interrupt has answered, so that
      // answer cannot wait for the checkpoint, which waits for the kill.
      return killed ? cancelling : done;
    },
    [flushHarnessEvents],
  );

  return { localCancels, cancelLocalTurn };
}

type UseTurnStopArgs = {
  sessionsRef: RefObject<Session[]>;
  movingChats: RefObject<Set<string>>;
  moveHolds: RefObject<Set<string>>;
  stoppingToMove: RefObject<boolean>;
  noteEffortStop: (sessionId: string) => void;
  cancelLocalTurn: (
    sessionId: string,
    kill: boolean,
    killed?: Promise<void>,
  ) => Promise<void[]> | Promise<[void[], void]>;
  onStopRef: RefObject<((sessionId: string, managed?: boolean) => unknown) | null>;
};

export function useTurnStop(args: UseTurnStopArgs) {
  const {
    sessionsRef,
    movingChats,
    moveHolds,
    stoppingToMove,
    noteEffortStop,
    cancelLocalTurn,
    onStopRef,
  } = args;

  const onStop = useCallback(
    (sessionId: string, managed = false) => {
      noteEffortStop(sessionId);
      // From here a hold is the user's own pause, until a move says otherwise.
      moveHolds.current.delete(sessionId);
      if (!stoppingToMove.current) movingChats.current.delete(sessionId);
      const remote = sessionsRef.current.find((s) => s.id === sessionId);
      if (remote && runsElsewhere(remote)) {
        // The phone and the CLI wait on this for the owner to have been asked.
        const asked = elsewhereActions(sessionId)?.stop();
        if (!(asked instanceof Promise)) {
          return undefined;
        }
        // A caller that does not wait (a shortcut) has nothing to catch.
        void asked.catch(() => undefined);
        return asked;
      }
      if (!managed) {
        const stopping = orchestrator.stopForSession(sessionId);
        if (stopping) {
          void stopping.catch(console.error);
          return stopping;
        }
      }
      // A runtime-owned chat stops through its runtime, which interrupts the
      // turn and kills the child only if the turn has not ended in time.
      const runtime = chatRuntime(sessionId, remote);
      if (runtime) {
        runtime.dispatch({ type: "stop" });
        return runtimeIdle(runtime);
      }
      return cancelLocalTurn(sessionId, true);
    },
    [cancelLocalTurn],
  );
  onStopRef.current = onStop;

  // The person's Stop also ends a pull request watch. The app's own stops
  // (managed, or `stopTurn`) leave it.
  const personStop = useCallback(
    (sessionId: string, managed = false) => {
      if (!managed) {
        void endPrWatch(sessionId);
      }
      return onStop(sessionId, managed);
    },
    [onStop],
  );

  return { onStop: personStop, stopTurn: onStop };
}

type UseReleaseMovedRuntimeArgs = {
  sessions: Session[];
  sessionsRef: RefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  setQueueDispatchVersion: Dispatch<SetStateAction<number>>;
  moveHolds: RefObject<Set<string>>;
  outgoingStops: RefObject<Map<string, Promise<void>>>;
  leaveOutgoingRuntime: RefObject<(session: Session) => Session>;
};

export function useReleaseMovedRuntime(args: UseReleaseMovedRuntimeArgs) {
  const {
    sessions,
    sessionsRef,
    setSessions,
    setQueueDispatchVersion,
    moveHolds,
    outgoingStops,
    leaveOutgoingRuntime,
  } = args;

  // A chat that moved to another provider takes over from its old runtime
  // once that runtime's own turn is over (`takeOverMovedQueue`), and the
  // runtime goes: Stop, answers and the queue belong to the new provider.
  const releasedRuntimes = useRef(new WeakSet<object>());
  /** What a chat is without the runtime it moved away from, read from that
   * runtime once: the turn it showed is over (`outgoing`; left out, a switch
   * away from this runtime's provider says so), and what the runtime left is
   * the chat's own queue. */
  const takeFromMoved = (
    runtime: NonNullable<ReturnType<typeof runtimeFor>>,
    sessionId: string,
    outgoing?: boolean,
  ): ((current: Session) => Session) => {
    // The chat takes the queue without its holds. A steer that may already
    // have arrived, or was refused, must not go by itself: the user decides.
    const snapshot = runtime.snapshot();
    if (
      snapshot.steeringIds.length ||
      snapshot.holds.some((h) => h.key === KEPT_QUIT_HOLD || h.key.startsWith("refused:"))
    ) {
      moveHolds.current.delete(sessionId);
    }
    const left = runtime.unsent();
    const goOn = isMonoSession(sessionId) && monoQueueGoesOn(snapshot);
    return (current) => {
      // Only a switch away from this runtime's provider still shows its turn;
      // a later switch away from the provider the chat moved to does not.
      const pending = pendingComposerSwitch(current);
      const taken = takeOverMovedQueue(
        current,
        left,
        outgoing ?? (!!pending && usesSessionRuntime({ harness: pending.from }, false)),
        goOn,
      );
      // The agent the Mono had already picked answers the old agent's limit:
      // what waited goes on there. A switch of account alone keeps the limit,
      // which its Continue needs.
      return goOn && left.length && pending && pending.from !== current.harness
        ? leaveLimitForPickedAgent(taken)
        : taken;
    };
  };
  /** The chat's next turn waits for this: a runtime it left being down. A
   * stop it already waits for is waited for too. */
  const waitForOutgoing = (sessionId: string, down: Promise<void>) => {
    const earlier = outgoingStops.current.get(sessionId);
    const stopped = earlier
      ? Promise.all([earlier, down]).then(() => undefined)
      : down;
    outgoingStops.current.set(sessionId, stopped);
    void stopped.then(() => {
      if (outgoingStops.current.get(sessionId) === stopped)
        outgoingStops.current.delete(sessionId);
    });
  };
  const releaseMovedRuntime = useCallback((sessionId: string) => {
    const runtime = runtimeFor(sessionId);
    const current = sessionsRef.current.find((s) => s.id === sessionId);
    if (
      !runtime ||
      !current ||
      chatRuntime(sessionId, current) ||
      releasedRuntimes.current.has(runtime)
    )
      return;
    releasedRuntimes.current.add(runtime);
    const updated = takeFromMoved(runtime, sessionId)(current);
    // Idle, but a kill an earlier Stop fell back to may still be landing.
    waitForOutgoing(sessionId, runtime.stopped().catch(console.error));
    // Dropped once this change has reached every listener: a switch that
    // stopped this turn is waiting on `runtimeIdle` for the same change.
    queueMicrotask(() => {
      if (runtimeFor(sessionId) === runtime)
        void disposeRuntime(sessionId, true);
    });
    // What it left is looked at again, also when the chat shows no change.
    setQueueDispatchVersion((value) => value + 1);
    if (updated === current) return;
    const next = sessionsRef.current.map((s) =>
      s.id === sessionId ? updated : s,
    );
    sessionsRef.current = next;
    setSessions(next);
  }, []);
  // A send after a switch does the same at once, whatever the old runtime is
  // doing: a turn it still runs is stopped as Stop would stop it, and ends
  // out of sight. Answers the chat as it is to be sent from (`session` may
  // carry a plan's build target the stored chat does not have yet).
  leaveOutgoingRuntime.current = (session) => {
    const sessionId = session.id;
    const runtime = runtimeFor(sessionId);
    if (!runtime) return session;
    runtime.dispatch({ type: "stop" });
    let next = session;
    if (!releasedRuntimes.current.has(runtime)) {
      releasedRuntimes.current.add(runtime);
      const take = takeFromMoved(runtime, sessionId, true);
      updateSessionState(sessionsRef, setSessions, (prev) =>
        prev.map((s) => (s.id === sessionId ? take(s) : s)),
      );
      next = take(session);
    }
    // Also when it was idle: a kill an earlier Stop fell back to may still be
    // landing.
    waitForOutgoing(sessionId, retireRuntime(sessionId));
    return next;
  };
  useEffect(() => {
    for (const session of sessions) releaseMovedRuntime(session.id);
  }, [sessions, releaseMovedRuntime]);

  return { releaseMovedRuntime };
}

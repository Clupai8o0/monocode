import type { Dispatch, RefObject, SetStateAction } from "react";
import { updateSessionState } from "../../../app/model/sessionState";
import type { SubmissionAcceptance } from "../../../app/model/submissionAcceptance";
import {
  appendSteerUser,
  appendUser,
  applyHarnessEvent,
  cancelHarnessTurn,
  canSteerHarness,
  forgetHarnessEarlyStop,
  forgetHarnessSession,
  respondHarnessApproval,
  respondHarnessQuestion,
  steerHarnessTurn,
  stopHarnessJob,
  stopHarnessSession,
  stopStreaming,
  watchHarnessSession,
  type HarnessEvent,
} from "../../../integrations/harness";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { nudgeWatchedFiles } from "../../files/model/fileWatch";
import { inboxAskPrompt } from "../../inbox/model/inboxAsk";
import { queuedPhoneRequest, trackPhoneSend } from "../../mobile/model/phoneRequest";
import { isMonoSession } from "../../monos/model/mono";
import { isHabitRun } from "../../monos/model/monoHabits";
import { acknowledgeMonoMessage } from "../../monos/model/monoMessaging";
import { composeNoteMessage, type NoteCardMeta, type NoteComposerCard } from "../../notes";
import { announceSessionFinished } from "../../notifications/model/notifications";
import { onRuntimeMessage } from "../../onboarding/model/onboarding";
import { orchestrator } from "../../orchestration/model/orchestration";
import { accountStartError } from "../../providers/model/autoAccount";
import {
  selectedProviderAccountId,
  supportsProviderAccounts,
} from "../../providers/model/providerAccounts";
import { effortBeforeQueueDrain } from "../hooks/useEffortAsks";
import { displayAttachments, prepareAttachments } from "../model/attachments";
import { notifyReviewChanged } from "../model/checkpoint";
import { emitEffortChange, endedForEffortRaise, withEffortChange } from "../model/effortAsk";
import { withEffortStay } from "../model/effortNote";
import { isPreparingHandoff, lastHandoffBlock, sessionChildHarnesses } from "../model/handoff";
import { needsOwnTurn } from "../model/messageQueue";
import { needsModelPick } from "../model/models";
import { preparePrompt } from "../model/promptPreparation";
import {
  sessionWorkCwd,
  type QueuedMessage,
  type SecondOpinionMeta,
  type Session,
} from "../model/session";
import type { HandbackMeta } from "../model/sessionHandback";
import { projectRuntime, retryOptions, runtimeFor, type AppTurnHooks } from "./appRuntimes";
import {
  chatRuntime,
  finishesInTurn,
  runtimeEligible,
  takesSendOn,
  type Submit,
  type SubmitOptions,
} from "./chatTurns";
import { TurnNotReadyError, type PortTurnResult, type TurnSink } from "./runtimeTypes";

type UseTurnHooksArgs = {
  sessionsRef: RefObject<Session[]>;
  setSessions: Dispatch<SetStateAction<Session[]>>;
  runtimeHooksRef: RefObject<AppTurnHooks | null>;
  runtimeSubmitOptions: RefObject<Map<string, SubmitOptions>>;
  runtimeFailedRequest: RefObject<Map<string, string>>;
  turnsToFinish: RefObject<Map<string, string>>;
  runtimeStartAccepted: RefObject<Map<string, SubmissionAcceptance>>;
  runtimeSyncSendId: RefObject<string | undefined>;
  outgoingStops: RefObject<Map<string, Promise<void>>>;
  moveHolds: RefObject<Set<string>>;
  movingChats: RefObject<Set<string>>;
  postHandbackRef: RefObject<
    (worker: Session, outcome?: HandbackMeta["outcome"]) => void
  >;
  activeSessionIdRef: RefObject<string | undefined>;
  compactTurn: (sessionId: string, sink?: TurnSink) => Promise<PortTurnResult>;
  submitSession: Submit;
  userTurnCards: (
    noteCard: NoteComposerCard | undefined,
    secondOpinion?: SecondOpinionMeta,
  ) => { noteCard?: NoteCardMeta; secondOpinion?: SecondOpinionMeta } | undefined;
  flushHarnessEvents: () => void;
  cancelLocalTurn: (
    sessionId: string,
    kill: boolean,
    killed?: Promise<void>,
  ) => Promise<void[]> | Promise<[void[], void]>;
  releaseMovedRuntime: (sessionId: string) => void;
  applyLiveSettings: (session: Session) => void;
  enqueueHarnessEvent: (sessionId: string, event: HarnessEvent) => void;
  late: () => {
    nudgeWorkspace: (cwd?: string) => void;
    nudgeOpenEditors: (event: HarnessEvent, cwd: string) => void;
    trackSessionEdits: (sessionId: string, cwd: string, event: HarnessEvent) => void;
    linkOpenedPr?: (sessionId: string, event: HarnessEvent) => void;
  };
};

export function useTurnHooks(args: UseTurnHooksArgs) {
  const {
    sessionsRef,
    setSessions,
    runtimeHooksRef,
    runtimeSubmitOptions,
    runtimeFailedRequest,
    turnsToFinish,
    runtimeStartAccepted,
    runtimeSyncSendId,
    outgoingStops,
    moveHolds,
    movingChats,
    postHandbackRef,
    activeSessionIdRef,
    compactTurn,
    submitSession,
    userTurnCards,
    flushHarnessEvents,
    cancelLocalTurn,
    releaseMovedRuntime,
    applyLiveSettings,
    enqueueHarnessEvent,
    late,
  } = args;

  /** The Mono message, when its bubble is already in the chat. */
  const shownMonoBubble = (sessionId: string, message: QueuedMessage) => {
    const blockId = message.blockId ?? message.id;
    const session = sessionsRef.current.find((s) => s.id === sessionId);
    return isMonoSession(sessionId) &&
      session?.blocks.some((block) => block.id === blockId)
      ? { ...message, blockId }
      : undefined;
  };

  runtimeHooksRef.current = {
    compactTurn,
    startTurn: (sessionId, request, sink) =>
      new Promise((resolve) => {
        // A failed request keeps its options for Retry until another starts.
        const failed = runtimeFailedRequest.current.get(sessionId);
        if (failed !== undefined && failed !== request.id)
          runtimeSubmitOptions.current.delete(failed);
        runtimeFailedRequest.current.delete(sessionId);
        const original = runtimeSubmitOptions.current.get(request.id) ?? {};
        runtimeSubmitOptions.current.delete(request.id);
        let settled = false;
        let rewound = false;
        const onResendRejected: SubmitOptions["onResendRejected"] =
          original.resendEdited
            ? (recovery) => {
                if (recovery.providerRewound) {
                  rewound = true;
                  const kept = runtimeSubmitOptions.current.get(request.id);
                  if (kept)
                    runtimeSubmitOptions.current.set(
                      request.id,
                      retryOptions(kept, true),
                    );
                }
                original.onResendRejected?.(recovery);
              }
            : original.onResendRejected;
        const awaited = !!original.onSettled;
        const inTurn = finishesInTurn(sessionId, {
          ...original,
          intent: request.intent,
          awaited,
        });
        if (inTurn) turnsToFinish.current.set(sessionId, request.id);
        else turnsToFinish.current.delete(sessionId);
        const finish = (result: PortTurnResult) => {
          if (settled) return;
          settled = true;
          // A stopped turn can settle late, after the next one has started.
          if (turnsToFinish.current.get(sessionId) === request.id)
            turnsToFinish.current.delete(sessionId);
          if (result.status === "failed") {
            runtimeSubmitOptions.current.set(
              request.id,
              retryOptions(original, rewound),
            );
            runtimeFailedRequest.current.set(sessionId, request.id);
          }
          resolve(result);
        };
        const notStarted = (error?: unknown) =>
          finish({
            status: "failed",
            error:
              error instanceof Error
                ? error.message
                : "The chat could not start this message.",
          });
        // A passed-on app request is queued under its own id, and so is the
        // phone's: after a restart the options kept beside it are gone.
        const appRequestId = request.appTarget
          ? request.id
          : (original.appRequestId ?? queuedPhoneRequest(request.id));
        // Stop on a message the app was still preparing drops it here, so an
        // agent that kept that Stop for it would stop this message instead.
        const starting = sessionsRef.current.find((s) => s.id === sessionId);
        for (const id of starting ? sessionChildHarnesses(starting) : [])
          forgetHarnessEarlyStop(id, sessionId);
        const accepted = submitSession(
          sessionId,
          request.text,
          request.attachments,
          {
            ...original,
            ...(request.appTarget ? { appTarget: request.appTarget } : {}),
            appRequestId,
            habitTurn: request.habitTurn ?? original.habitTurn,
            onResendRejected,
            followUpBehavior: undefined,
            monoBubble: shownMonoBubble(sessionId, request),
            // A started chat's report says what it is itself: the options
            // kept beside a send are gone after a restart.
            ...(request.monoSessionCompletion
              ? {
                  monoSessionCompletion: request.monoSessionCompletion,
                  appRequestId: request.id,
                }
              : {}),
            intent: request.intent,
            noteCard: request.noteCard,
            handoffCard: request.handoffCard,
            runtimeTurn: sink,
            awaited,
            onSettled: (outcome) => {
              original.onSettled?.(outcome);
              finish(
                outcome.status === "completed"
                  ? { status: "completed" }
                  : outcome.status === "cancelled"
                    ? { status: "interrupted" }
                    : {
                        status: "failed",
                        error: outcome.error ?? "The turn failed.",
                      },
              );
            },
          },
        );
        if (appRequestId && typeof accepted !== "boolean") {
          trackPhoneSend(sessionId, appRequestId, accepted);
        }
        if (runtimeSyncSendId.current === request.id)
          runtimeStartAccepted.current.set(request.id, accepted);
        if (accepted === false) notStarted();
        else if (accepted !== true)
          void accepted.then(
            (ok) => {
              if (!ok) notStarted();
            },
            notStarted,
          );
      }),
    steerTurn: async (sessionId, message, guard) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session)
        throw new TurnNotReadyError("The chat closed before the follow-up");
      // The Operator's guidance goes as written, whatever it starts with.
      if (
        !canSteerHarness(session.harness) ||
        (!message.guidance && needsOwnTurn(message))
      )
        throw new TurnNotReadyError("Runs as its own turn");
      guard.preparing();
      const cwd = sessionWorkCwd(session);
      const prepared = await prepareAttachments(message.attachments);
      const prompt = message.guidance
        ? message.text
        : // A follow-up to an Inbox ask keeps the item it is about.
          inboxAskPrompt(
            session.inboxAsk,
            await preparePrompt(
              composeNoteMessage(message.noteCard, message.text),
              { harness: session.harness, sessionId, cwd },
            ),
          );
      // Kept for its own turn, which shows why this login can't be used here.
      if (
        supportsProviderAccounts(session.harness) &&
        accountStartError(
          session.harness,
          session.providerAccountId ??
            selectedProviderAccountId(session.harness, session.cwd),
          session.cwd,
        )
      ) {
        // Guidance is never kept for a turn of its own: its sender is told why.
        if (message.guidance) {
          throw new Error("This agent's login can't be used in this folder");
        }
        throw new TurnNotReadyError("This login can't be used in this folder");
      }
      // Kept the same way: its own turn says to pick another model.
      if (needsModelPick(session.harness, session.model)) {
        if (message.guidance) {
          throw new Error("This agent's model is no longer available");
        }
        throw new TurnNotReadyError("The chat's model is gone");
      }
      await steerHarnessTurn({
        harness: session.harness,
        sessionId,
        cwd,
        model: session.model,
        modelSettings: session.modelSettings,
        // A follow-up may not stop a turn someone waits for either, and
        // the Operator always waits for its worker's turn.
        text:
          message.guidance || turnsToFinish.current.has(sessionId)
            ? withEffortStay(session, prompt)
            : prompt,
        attachments: prepared,
      }, guard.beginDelivery);
      if (!guard.waiting()) return;
      // The Operator's guidance was shown before it was sent.
      if (message.guidance) return;
      // Shown once the provider has taken it, so a missed steer never leaves
      // a bubble behind: it goes back to the queue instead.
      flushHarnessEvents();
      // A Mono's message already has its bubble: fill it in.
      const bubble = shownMonoBubble(sessionId, message);
      // A steer skips the usual turn start that records a phone request.
      // Keep the receipt on its block after it leaves the runtime queue.
      const appRequestId = runtimeSubmitOptions.current.get(message.id)?.appRequestId ?? queuedPhoneRequest(message.id);
      const cards = { ...userTurnCards(message.noteCard), appRequestId };
      const next = sessionsRef.current.map((s) =>
        s.id !== sessionId
          ? s
          : bubble
            ? acknowledgeMonoMessage(s, bubble, {
                mode: "follow-up",
                cards,
              })
            : appendSteerUser(
                s,
                message.text,
                displayAttachments(message.attachments),
                cards,
              ),
      );
      sessionsRef.current = next;
      setSessions(next);
    },
    cancelTurn: (sessionId, killed, only) => {
      // A runtime the chat has left: the interrupt goes to its own agent,
      // and the chat, which shows the new agent's turn, is not touched.
      if (only) return cancelHarnessTurn(only, sessionId);
      // Stop while the handoff is being prepared: the agent the chat left is
      // not asked again, so its session goes once its own turn is down. The
      // chat's next turn waits for that (`outgoingStops`).
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      const from =
        session && isPreparingHandoff(session)
          ? lastHandoffBlock(session.blocks)?.handoff?.from
          : undefined;
      const cancelled = cancelLocalTurn(sessionId, false, killed).then(() => undefined);
      if (from) {
        const cleared = (outgoingStops.current.get(sessionId) ?? Promise.resolve())
          .then(() => forgetHarnessSession(from, sessionId))
          .catch(console.error);
        outgoingStops.current.set(sessionId, cleared);
        void cleared.then(() => {
          if (outgoingStops.current.get(sessionId) === cleared)
            outgoingStops.current.delete(sessionId);
        });
      }
      return cancelled;
    },
    killTurn: async (sessionId, only) => {
      if (only) return stopHarnessSession(only, sessionId);
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      for (const id of session ? sessionChildHarnesses(session) : [])
        await stopHarnessSession(id, sessionId);
    },
    respondApproval: (sessionId, requestId, decision) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (session)
        respondHarnessApproval(session.harness, sessionId, requestId, decision);
    },
    respondQuestion: (sessionId, requestId, reply) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      return session
        ? respondHarnessQuestion(session.harness, sessionId, requestId, reply)
        : undefined;
    },
    changed: (sessionId, snapshot, previous) => {
      onRuntimeMessage(snapshot, previous);
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      if (!current) return;
      // A runtime left from before a move to another provider must not touch
      // that provider's turn: it only hands over what it still holds.
      if (!chatRuntime(sessionId, current)) {
        releaseMovedRuntime(sessionId);
        return;
      }
      // A provider switch can release the outgoing runtime as soon as it idles.
      const stoppedCompaction = snapshot.compacting && snapshot.phase === "stopping" &&
        previous?.phase !== "stopping";
      const projected = projectRuntime(
        stoppedCompaction
          ? applyHarnessEvent(current, { type: "status", text: "Compaction interrupted" })
          : current,
        snapshot,
      );
      const drain = previous?.compacting ? null : effortBeforeQueueDrain(projected, snapshot, previous);
      const change = drain?.change;
      const updated = change ? withEffortChange(projected, change) : projected;
      if (updated !== current) {
        const next = sessionsRef.current.map((s) =>
          s.id === sessionId ? updated : s,
        );
        sessionsRef.current = next;
        setSessions(next);
      }
      if (change) {
        applyLiveSettings(updated);
        emitEffortChange(sessionId, change);
      }
      if (drain?.resume && takesSendOn(updated)) {
        console.info(`[effort] ${sessionId}: sending on before the queue (${drain.resume.text})`);
        runtimeFor(sessionId)?.dispatch({ type: "queue.first", message: drain.resume });
      }
    },
    queuePausedByMove: (sessionId) => moveHolds.current.has(sessionId),
    canStart: (sessionId) => {
      const current = sessionsRef.current.find((s) => s.id === sessionId);
      return !!current && runtimeEligible(current);
    },
    // Slot 2: turns Claude starts by itself (a finished job woke it, or a
    // message reached it after its reply) and its background jobs.
    watchSession: (sessionId, handler) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (!session) return () => undefined;
      const cwdOf = () => {
        const live = sessionsRef.current.find((s) => s.id === sessionId);
        return live ? sessionWorkCwd(live) : session.cwd;
      };
      return watchHarnessSession(session.harness, sessionId, {
        turnStarted: (origin) => {
          flushHarnessEvents();
          const sink = handler.turnStarted(origin);
          // Joined into a sent turn: its events belong to that turn's rows.
          const started = runtimeFor(sessionId)?.snapshot();
          const own =
            started?.phase === "running" && started.turn?.origin === origin;
          if (own) {
            // A hidden row starts the turn, so its metrics and duration land
            // here, not on the message the user sent before.
            updateSessionState(sessionsRef, setSessions, (prev) =>
              prev.map((s) =>
                s.id === sessionId
                  ? appendUser(
                      s,
                      origin === "job"
                        ? "A background job finished."
                        : "Follow-up.",
                      [],
                      { internal: true },
                    )
                  : s,
              ),
            );
            if (origin === "job")
              enqueueHarnessEvent(sessionId, {
                type: "status",
                text: "Woken by a finished background job",
              });
          }
          return (event) => {
            const cwd = cwdOf();
            late().nudgeOpenEditors(event, cwd);
            if (!orchestrator.forSession(sessionId))
              late().trackSessionEdits(sessionId, cwd, event);
            late().linkOpenedPr?.(sessionId, event);
            enqueueHarnessEvent(sessionId, event);
            sink.event(event);
          };
        },
        turnEnded: (result) => {
          flushHarnessEvents();
          // The snapshot keeps the last turn after it ends: only a live
          // provider turn is this end's own.
          const live = runtimeFor(sessionId)?.snapshot();
          const owned =
            (live?.phase === "running" || live?.phase === "stopping") &&
            live.turn?.origin !== undefined;
          // Rows stop streaming before the runtime settles: settling can
          // start the next queued message at once.
          if (owned)
            updateSessionState(sessionsRef, setSessions, (prev) =>
              prev.map((s) => (s.id === sessionId ? stopStreaming(s) : s)),
            );
          // Before settling, which can start the next queued turn.
          const ended = owned
            ? sessionsRef.current.find((s) => s.id === sessionId)
            : undefined;
          const sentOn =
            ended &&
            result.status === "completed" &&
            takesSendOn(ended) &&
            endedForEffortRaise(ended);
          // Ended only to move the chat, which goes on right after.
          const moving = movingChats.current.has(sessionId);
          handler.turnEnded(result);
          if (!owned) return;
          if (ended?.startedBy && !sentOn && !moving)
            postHandbackRef.current(
              ended,
              result.status === "failed" ? "failed"
                : result.status === "interrupted" ? "stopped" : undefined,
            );
          const cwd = cwdOf();
          window.setTimeout(() => {
            // A failed turn gets its own "failed" banner from needs-you.
            if (
              ended &&
              !sentOn &&
              !moving &&
              !isHabitRun(sessionId) &&
              result.status !== "failed"
            )
              void announceSessionFinished(
                ended,
                sessionId === activeSessionIdRef.current,
              );
          }, 0);
          notifyReviewChanged(sessionId);
          notifyGitChanged({ cwd });
          late().nudgeWorkspace(cwd);
          nudgeWatchedFiles();
        },
        jobs: (jobs) => handler.jobs(jobs),
      });
    },
    stopJob: async (sessionId, id) => {
      const session = sessionsRef.current.find((s) => s.id === sessionId);
      if (session) await stopHarnessJob(session.harness, sessionId, id);
    },
  };
}

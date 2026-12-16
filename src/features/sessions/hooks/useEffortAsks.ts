import { useEffect, useRef } from "react";
import type { Session } from "../model/session";
import { BUSY_PHASES, type RuntimeSnapshot } from "../runtime/runtimeTypes";
import {
  effortAfterTurn,
  effortChangeFor,
  emitEffortChange,
  resumeIntentFor,
  resumeText,
  type EffortChange,
} from "../model/effortAsk";

/**
 * Slot 11a: when a turn ends, the reply's `Effort:` line switches the
 * session's effort for the next message. A reply that stopped on its line to
 * ask for more is sent on at the new level. A running turn is never stopped.
 */

export type EffortAskState = {
  /** Sessions busy at the last look. */
  wasBusy: Set<string>;
  /** Sessions the user stopped since their turn started. */
  stopped: Set<string>;
  /** Turns already read, so a busy flip without a new turn (compaction) replays nothing. */
  seen: Map<string, string>;
  /** Send-ons waiting for the new level to be in the session. */
  resumes: Map<string, { settingId: string; value: string }>;
};

export function newEffortAskState(): EffortAskState {
  return {
    wasBusy: new Set(),
    stopped: new Set(),
    seen: new Map(),
    resumes: new Map(),
  };
}

/** The last non-draft user block and the last block: what this turn is. */
function turnKey(session: Session): string {
  let user = "";
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    if (block.role === "user" && !block.draft) {
      user = block.id;
      break;
    }
  }
  return `${user}:${session.blocks[session.blocks.length - 1]?.id ?? ""}`;
}

export type EffortStep =
  | { kind: "change"; sessionId: string; change: EffortChange }
  | { kind: "send"; sessionId: string; text: string; intent?: "plan" | "orchestrate" };

/** The runtime can start a queued turn before React sees the idle snapshot.
 * A queued message takes the place of a send-on, so only change the setting. */
export function effortBeforeQueueDrain(
  projected: Session,
  previous: RuntimeSnapshot | undefined,
): EffortChange | null {
  if (
    projected.busy ||
    !projected.queuedMessages?.length ||
    !previous ||
    !BUSY_PHASES.has(previous.phase)
  ) {
    return null;
  }
  return effortChangeFor(projected);
}

/** What to do after this sessions update. Updates `state`. */
export function effortSteps(
  sessions: readonly Session[],
  state: EffortAskState,
): EffortStep[] {
  const steps: EffortStep[] = [];
  const busyNow = new Set<string>();
  for (const session of sessions) {
    if (session.busy) {
      busyNow.add(session.id);
      // The user got there first: theirs is the turn.
      state.resumes.delete(session.id);
      continue;
    }
    const pending = state.resumes.get(session.id);
    if (pending !== undefined) {
      if (session.modelSettings[pending.settingId] === pending.value) {
        state.resumes.delete(session.id);
        steps.push({
          kind: "send",
          sessionId: session.id,
          text: resumeText(pending.value),
          intent: resumeIntentFor(session),
        });
      }
      continue;
    }
    if (!state.wasBusy.has(session.id)) {
      continue;
    }
    const key = turnKey(session);
    const stopped = state.stopped.delete(session.id);
    if (state.seen.get(session.id) === key) {
      continue;
    }
    state.seen.set(session.id, key);
    const { change, resume } = effortAfterTurn(session, { stopped });
    if (change) {
      steps.push({ kind: "change", sessionId: session.id, change });
    }
    if (resume) {
      if (change) {
        // Sent once the new level is in the session, so it runs at it.
        state.resumes.set(session.id, {
          settingId: change.settingId,
          value: change.value,
        });
      } else {
        steps.push({
          kind: "send",
          sessionId: session.id,
          text: resumeText(resume),
          intent: resumeIntentFor(session),
        });
      }
    }
  }
  state.wasBusy = busyNow;
  return steps;
}

export function useEffortAsks(
  sessions: readonly Session[],
  apply: (sessionId: string, change: EffortChange) => void,
  send: (
    sessionId: string,
    text: string,
    intent?: "plan" | "orchestrate",
  ) => void,
): { noteStop: (sessionId: string) => void } {
  const state = useRef<EffortAskState | null>(null);
  state.current ??= newEffortAskState();
  const handlers = useRef({ apply, send });
  handlers.current = { apply, send };

  useEffect(() => {
    const steps = effortSteps(sessions, state.current!);
    for (const step of steps) {
      if (step.kind === "change") {
        console.info(
          `[effort] ${step.sessionId}: ${step.change.direction} to ${step.change.value} (model asked)`,
        );
        handlers.current.apply(step.sessionId, step.change);
        emitEffortChange(step.sessionId, step.change);
      } else {
        console.info(`[effort] ${step.sessionId}: sending on (${step.text})`);
        handlers.current.send(step.sessionId, step.text, step.intent);
      }
    }
  }, [sessions]);

  const noteStop = useRef((sessionId: string) => {
    state.current!.stopped.add(sessionId);
  }).current;
  return { noteStop };
}

import type { Session } from "../../sessions/model/session";

export type ArchiveMode =
  | {
      quiet: true;
      saved: Session | null;
      check?: () => void;
      /**
       * The chat's pull request was merged on GitHub and its folder has
       * nothing unsaved, so commits the local target lacks are not unmerged work.
       */
      mergedByPr?: boolean;
    }
  | { quiet: false; keepFolder: () => void };

/**
 * Why the app last refused to archive or delete a session, so Tidy can say so
 * beside the row instead of only in that chat. Read once, then forgotten.
 */
const refusals = new Map<string, string>();
/** Sessions Tidy is archiving right now; reasons for others are not kept. */
const expecting = new Set<string>();

/** Starts listening for this session's refusal, dropping any old reason. */
export function expectArchiveRefusal(sessionId: string) {
  refusals.delete(sessionId);
  expecting.add(sessionId);
}

export function noteArchiveRefusal(sessionId: string, reason: string) {
  if (expecting.has(sessionId)) {
    refusals.set(sessionId, reason);
  }
}

/** Notes a reason only when nothing more specific was noted first. */
export function noteArchiveRefusalIfNone(sessionId: string, reason: string) {
  if (!refusals.has(sessionId)) {
    noteArchiveRefusal(sessionId, reason);
  }
}

/** The reason noted for this session, if any; stops listening and forgets it. */
export function takeArchiveRefusal(sessionId: string): string | undefined {
  const reason = refusals.get(sessionId);
  refusals.delete(sessionId);
  expecting.delete(sessionId);
  return reason;
}

/** Why Tidy itself skipped a row, before asking the app. */
export const KEPT_CHANGED =
  "It changed, started working or needs you since this list was read.";
export const KEPT_UNREADABLE =
  "Its project could not be read just now, so it was left alone.";
export const KEPT_UNKNOWN = "The app did not archive it.";
export const KEPT_UNDO = "Left alone: Undo was pressed.";
export const NEEDS_ANSWER = "Needs your answer: ";

/** Keep each refusal with its own chat, even when an individual save throws. */
export async function archiveSelected(
  ids: readonly string[],
  archive: (id: string) => Promise<boolean>,
) {
  const archived: string[] = [];
  const reasons: Record<string, string> = {};
  for (const id of ids) {
    expectArchiveRefusal(id);
    let done = false;
    try {
      done = await archive(id);
    } catch (error) {
      noteArchiveRefusalIfNone(id, error instanceof Error ? error.message : String(error));
    }
    const refusal = takeArchiveRefusal(id);
    if (done) archived.push(id);
    else reasons[id] = refusal?.trim() || KEPT_UNKNOWN;
  }
  return { archived, kept: ids.length - archived.length, reasons };
}

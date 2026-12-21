/**
 * Why the app last refused to archive or delete a session, so Tidy can say so
 * beside the row instead of only in that chat. Read once, then forgotten.
 */
const refusals = new Map<string, string>();

export function noteArchiveRefusal(sessionId: string, reason: string) {
  refusals.set(sessionId, reason);
}

/** The reason noted for this session, if any, and forgets it. */
export function takeArchiveRefusal(sessionId: string): string | undefined {
  const reason = refusals.get(sessionId);
  refusals.delete(sessionId);
  return reason;
}

/** Used before each try, so an old reason can't stand in for a new one. */
export function clearArchiveRefusal(sessionId: string) {
  refusals.delete(sessionId);
}

/** Why Tidy itself skipped a row, before asking the app. */
export const KEPT_CHANGED =
  "It changed, started working or needs you since this list was read.";
export const KEPT_UNREADABLE =
  "Its project could not be read just now, so it was left alone.";
export const KEPT_NOT_TRIED = "Not tried: Tidy stops at the first refusal.";
export const KEPT_UNKNOWN = "The app did not archive it.";

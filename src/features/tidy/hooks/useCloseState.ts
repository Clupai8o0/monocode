import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
  cachedCloseState,
  requestCloseState,
  subscribeCloseStates,
  type CloseState,
} from "../model/closeState";

/**
 * Slot 5: a session row's close line ("Safe to close" ...). Read once per
 * save, and only while the row is mounted and the session is not working, so
 * a streaming turn never re-reads its transcript.
 */
export function useCloseState(
  sessionId: string,
  updatedAt: number,
  enabled: boolean,
): CloseState | null {
  const read = useCallback(
    () => (enabled ? cachedCloseState(sessionId, updatedAt) : null),
    [enabled, sessionId, updatedAt],
  );
  const state = useSyncExternalStore(subscribeCloseStates, read);
  useEffect(() => {
    if (enabled) requestCloseState(sessionId, updatedAt);
  }, [enabled, sessionId, updatedAt]);
  return state;
}

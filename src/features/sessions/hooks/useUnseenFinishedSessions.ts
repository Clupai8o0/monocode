import { useRef } from "react";
import { isLiveAgentSession } from "../model/liveAgents";
import type { Session } from "../model/session";
import { nextUnseenFinishedSessions } from "../model/sessionDone";

export function useUnseenFinishedSessions(
  sessions: Session[],
  busySessionIds: ReadonlySet<string>,
  activeSessionId?: string,
  /** Changes when the user clears the bell's list: every mark goes. */
  clearToken = 0,
): Set<string> {
  const busyForDoneRef = useRef(busySessionIds);
  const focusedForDoneRef = useRef(activeSessionId);
  const unseenFinishedRef = useRef<Set<string>>(new Set());
  const clearedRef = useRef(clearToken);
  if (clearedRef.current !== clearToken) {
    clearedRef.current = clearToken;
    if (unseenFinishedRef.current.size > 0) unseenFinishedRef.current = new Set();
  }
  if (
    busyForDoneRef.current !== busySessionIds ||
    focusedForDoneRef.current !== activeSessionId
  ) {
    unseenFinishedRef.current = nextUnseenFinishedSessions({
      previousBusyIds: busyForDoneRef.current,
      busyIds: busySessionIds,
      previousUnseenIds: unseenFinishedRef.current,
      focusedSessionId: activeSessionId,
      untrackedIds: new Set(
        sessions
          .filter((session) => !isLiveAgentSession(session))
          .map((session) => session.id),
      ),
    });
    busyForDoneRef.current = busySessionIds;
    focusedForDoneRef.current = activeSessionId;
  }
  return unseenFinishedRef.current;
}

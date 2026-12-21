import type { Session } from "./session";

/** Inbox discussions and orchestration workers have their own panels, so
 * they are never tracked as finished-but-unseen chats. */
export function isLiveAgentSession(
  session: Pick<Session, "inboxAsk" | "orchestrationLeadId">,
): boolean {
  return !session.inboxAsk && !session.orchestrationLeadId;
}

import type { Block, Session } from "../../features/sessions/model/session";

/** The status row that opens a turn the phone or another session started. */
export const REMOTE_TURN_STATUS = "Turn from your phone (Remote Control)";

/** Whether this message starts a turn: not a follow-up, and not still queued. */
export function startsTurn(session: Session, block: Block): boolean {
  return (
    block.role === "user" &&
    (block.sentAt == null || block.startedAt != null) &&
    !session.queuedMessages?.some((message) => message.blockId === block.id)
  );
}

function lastIndex(blocks: Block[], matches: (block: Block) => boolean): number {
  for (let at = blocks.length - 1; at >= 0; at--) {
    if (matches(blocks[at])) {
      return at;
    }
  }
  return -1;
}

/**
 * Where the running remote turn's output goes: above the message sent while it
 * ran, or at the end when none was. Below that message, it would read as the
 * answer to it.
 */
export function remoteTurnEnd(session: Session): number {
  const { blocks } = session;
  const opened = lastIndex(
    blocks,
    (block) => block.role === "system" && block.text === REMOTE_TURN_STATUS,
  );
  const waiting =
    opened < 0
      ? // Its first row is on its way: the message was sent just before it.
        lastIndex(blocks, (block) => startsTurn(session, block))
      : blocks.findIndex((block, at) => at > opened && startsTurn(session, block));
  return waiting < 0 ? blocks.length : waiting;
}

/** Whether the last turn in the transcript is a remote one. */
export function endsInRemoteTurn(session: Session): boolean {
  return (
    session.blocks.some(
      (block) => block.role === "system" && block.text === REMOTE_TURN_STATUS,
    ) && remoteTurnEnd(session) === session.blocks.length
  );
}

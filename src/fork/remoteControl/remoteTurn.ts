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

function lastOpening(blocks: Block[]): number {
  return lastIndex(
    blocks,
    (block) => block.role === "system" && block.text === REMOTE_TURN_STATUS,
  );
}

/** The message sent since the running remote turn began, if any. */
function firstTurnAfter(session: Session, opened: number): number {
  const at = session.blocks.findIndex(
    (block, index) => index > opened && startsTurn(session, block),
  );
  return at < 0 ? session.blocks.length : at;
}

/** A message sent just before the remote turn began: nothing answers it yet. */
function unansweredMessage(session: Session): number {
  const { blocks } = session;
  const last = lastIndex(blocks, (block) =>
    block.role === "user"
      ? startsTurn(session, block)
      : block.role !== "system" || block.notice === "error",
  );
  return blocks[last]?.role === "user" ? last : blocks.length;
}

/**
 * Where a remote turn's output goes: above the message sent while it ran, or
 * at the end when none was. Below that message, it would read as the answer to
 * it. `opening` is for the turn's first row, which marks where it began.
 */
export function remoteTurnEnd(session: Session, opening = false): number {
  const opened = opening ? -1 : lastOpening(session.blocks);
  return opened < 0 ? unansweredMessage(session) : firstTurnAfter(session, opened);
}

/** Whether the last turn in the transcript is a remote one. */
export function endsInRemoteTurn(session: Session): boolean {
  const opened = lastOpening(session.blocks);
  return opened >= 0 && firstTurnAfter(session, opened) === session.blocks.length;
}

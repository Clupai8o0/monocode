import { TurnNotReadyError } from "../../../integrations/harness/core/types";
import type { NoteComposerCard } from "../../notes";
import type { HandoffComposerCard } from "./handoff";
import type {
  Attachment,
  QueuedMessage,
  Session,
  TurnIntent,
} from "./session";

export type FailedSteer = {
  /** Transcript block id inserted by appendSteerUser for this attempt. */
  blockId?: string;
  text: string;
  attachments: Attachment[];
  noteCard?: NoteComposerCard;
  handoffCard?: HandoffComposerCard;
  intent?: TurnIntent;
  appRequestId?: string;
  queuedMessageId?: string;
  /** Send order of this steer, taken when it was sent (before any slow preparation). */
  seq?: number;
};

/**
 * When a mid-turn steer loses the race with turn completion (`TurnNotReadyError`),
 * withdraw its optimistic user row and place the message at the head of the queue
 * so the normal queue pump delivers it as the next turn (a paused queue stays paused).
 *
 * Returns `null` for any other error so the caller keeps reporting `session.error`.
 */
export function fallbackFailedSteer(
  session: Session,
  failed: FailedSteer,
  error: unknown,
  options: { pause?: boolean } = {},
): Session | null {
  if (!(error instanceof TurnNotReadyError)) return null;
  const id =
    failed.appRequestId ?? failed.queuedMessageId ?? crypto.randomUUID();
  const message: QueuedMessage = {
    id,
    text: failed.text,
    attachments: failed.attachments,
    missedSteer: failed.seq ?? Number.MAX_SAFE_INTEGER,
    ...(failed.appRequestId ? { appRequestId: failed.appRequestId } : {}),
    ...(failed.noteCard ? { noteCard: failed.noteCard } : {}),
    ...(failed.handoffCard ? { handoffCard: failed.handoffCard } : {}),
    ...(failed.intent !== undefined ? { intent: failed.intent } : {}),
  };
  const blocks = failed.blockId
    ? session.blocks.filter((block) => block.id !== failed.blockId)
    : session.blocks;
  const remaining = (session.queuedMessages ?? []).filter(
    (entry) => entry.id !== id,
  );
  // Missed steers sit at the head in the order they were sent, even when a
  // later one (no attachments to prepare) failed first.
  const seq = message.missedSteer ?? Number.MAX_SAFE_INTEGER;
  let at = 0;
  while (at < remaining.length) {
    const other = remaining[at]?.missedSteer;
    if (other === undefined || other > seq) break;
    at += 1;
  }
  return {
    ...session,
    blocks,
    turnReady: false,
    queuedMessages: [
      ...remaining.slice(0, at),
      message,
      ...remaining.slice(at),
    ],
    // Same rule as a message queued mid-turn: a queue paused by Stop stays
    // paused (the message waits under Resume), and so does one whose Stop
    // came while this steer was still on its way; otherwise it runs next.
    queueStatus:
      options.pause || session.queueStatus === "paused" ? "paused" : "active",
    editingQueuedMessageId:
      session.editingQueuedMessageId === id
        ? undefined
        : session.editingQueuedMessageId,
  };
}

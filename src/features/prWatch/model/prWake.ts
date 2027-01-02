import { needsItems } from "../../needsYou/model/needsYou";
import type { Session } from "../../sessions/model/session";
import type { PrEvent } from "../data/prWatchApi";

/** Where a chat that is not in this window's open list stands. */
export type ChatPlace = "closed" | "archived" | "deleted" | "removed" | "unread";

export type WakeDeps = {
  /** The chats open in this window, read again at every call. */
  sessions: () => readonly Session[];
  place: (sessionId: string) => Promise<ChatPlace>;
  /** This window only shows the chat: another window runs it. */
  viewed: (sessionId: string) => boolean;
  /** For a chat not open here: another window runs it. */
  elsewhere: (sessionId: string) => Promise<boolean>;
  /** The app or this window is closing: nothing more is taken. */
  closing: () => boolean;
  take: (sessionId: string, kind: PrEvent["kind"]) => Promise<PrEvent | null>;
  /** Undoes a take; false means it could not be undone. */
  putBack: (event: PrEvent) => Promise<boolean>;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
  /** Lets go of a chat this delivery opened in the background. */
  release: (sessionId: string) => void;
  submitSession: (
    sessionId: string,
    text: string,
    attachments: [],
  ) => boolean | Promise<boolean>;
  note: (sessionId: string, text: string) => void;
  onSettled: (event: PrEvent) => void;
};

/**
 * True when this chat can take a wake now. A running turn, a queued message,
 * a usage limit, or an approval or question (from the needs-you model) waits
 * for the next tick.
 */
export function shouldWake(chat: Session): boolean {
  if (chat.busy || chat.runtimeBusy) {
    return false;
  }
  if (chat.usageLimit) {
    return false;
  }
  if ((chat.queuedMessages?.length ?? 0) > 0) {
    return false;
  }
  const waiting = needsItems({
    sessions: [chat],
    runtimes: new Map(),
    seenFailures: new Set(),
    now: 0,
  }).some((item) => item.kind === "approval" || item.kind === "question");
  return !waiting;
}

export function wakeNote(reason: string): string {
  return `Could not wake this chat: ${reason}`;
}

function reasonOf(error: unknown): string {
  if (typeof error === "string" && error.trim()) {
    return error.trim();
  }
  if (error instanceof Error && error.message.trim()) {
    return error.message.trim();
  }
  return "the message was not sent";
}

/**
 * Hands each pending pull-request event to one window.
 * A merged or closed pull request is not taken here. Only the window that
 * runs a chat takes its wake, once the chat can be sent to; a wake that is
 * then not sent is put back. A failed event does not stop the others.
 */
export async function deliverPrEvents(
  events: readonly PrEvent[],
  deps: WakeDeps,
): Promise<void> {
  for (const event of events) {
    try {
      if (event.kind !== "wake") {
        deps.onSettled(event);
      } else {
        await deliverWake(event.sessionId, deps);
      }
    } catch {
      // The event stays, or comes again with the next poll.
    }
  }
}

/** A wake nobody can receive is taken so that it is not offered again. */
async function drop(sessionId: string, deps: WakeDeps): Promise<void> {
  if (!deps.closing()) {
    await deps.take(sessionId, "wake");
  }
}

async function deliverWake(sessionId: string, deps: WakeDeps): Promise<void> {
  const find = () => deps.sessions().find((row) => row.id === sessionId);
  const open = find();
  if (open) {
    if (deps.viewed(sessionId)) {
      return;
    }
    if (open.worktreeRemoved) {
      await drop(sessionId, deps);
    } else if (shouldWake(open)) {
      await takeAndSend(sessionId, open, deps);
    }
    return;
  }
  const place = await deps.place(sessionId);
  if (place === "unread") {
    return;
  }
  if (place !== "closed") {
    await drop(sessionId, deps);
    return;
  }
  if (await deps.elsewhere(sessionId)) {
    return;
  }
  try {
    const opened = await deps.ensureOpenSession(sessionId);
    if (opened) {
      await takeAndSend(sessionId, opened, deps);
    }
  } finally {
    deps.release(sessionId);
  }
}

async function takeAndSend(
  sessionId: string,
  known: Session,
  deps: WakeDeps,
): Promise<void> {
  const ready = () => {
    const chat = deps.sessions().find((row) => row.id === sessionId) ?? known;
    return !deps.closing() && !deps.viewed(sessionId) && shouldWake(chat);
  };
  if (!ready()) {
    return;
  }
  const taken = await deps.take(sessionId, "wake");
  if (!taken) {
    return;
  }
  if (!ready()) {
    await deps.putBack(taken);
    return;
  }
  let failure: string;
  try {
    if (await deps.submitSession(sessionId, taken.text, [])) {
      return;
    }
    failure = "the message was not sent";
  } catch (error) {
    failure = reasonOf(error);
  }
  deps.note(sessionId, wakeNote(failure));
  await deps.putBack(taken);
}

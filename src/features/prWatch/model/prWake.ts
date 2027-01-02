import { needsItems } from "../../needsYou/model/needsYou";
import type { Session } from "../../sessions/model/session";
import type { PrEvent } from "../data/prWatchApi";

/** Where a chat that is not in this window's open list stands. */
export type ChatPlace = "live" | "closed" | "archived" | "deleted" | "unread";

export type WakeDeps = {
  sessions: readonly Session[];
  place: (sessionId: string) => Promise<ChatPlace>;
  take: (sessionId: string, kind: PrEvent["kind"]) => Promise<PrEvent | null>;
  ensureOpenSession: (sessionId: string) => Promise<Session | null>;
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
 * or an approval or question (from the needs-you model) waits for the next tick.
 */
export function shouldWake(chat: Session): boolean {
  if (chat.busy || chat.runtimeBusy) {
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
  return "the chat could not be opened";
}

/**
 * Hands each pending pull-request event to one window.
 * A merged or closed pull request is not taken here. A wake is taken only
 * when the chat is idle, archived, or gone, and only the window that receives
 * it sends.
 */
export async function deliverPrEvents(
  events: readonly PrEvent[],
  deps: WakeDeps,
): Promise<void> {
  for (const event of events) {
    if (event.kind !== "wake") {
      deps.onSettled(event);
      continue;
    }
    const chat = deps.sessions.find((row) => row.id === event.sessionId);
    if (chat) {
      if (!shouldWake(chat)) {
        continue;
      }
    } else {
      const place = await deps.place(event.sessionId);
      if (place === "unread") {
        continue;
      }
      if (place === "archived" || place === "deleted") {
        await deps.take(event.sessionId, "wake");
        continue;
      }
    }
    const taken = await deps.take(event.sessionId, "wake");
    if (!taken) {
      continue;
    }
    let opened: Session | null;
    try {
      opened = await deps.ensureOpenSession(event.sessionId);
    } catch (error) {
      deps.note(event.sessionId, wakeNote(reasonOf(error)));
      continue;
    }
    if (!opened) {
      deps.note(event.sessionId, wakeNote("the chat could not be opened"));
      continue;
    }
    try {
      const accepted = await deps.submitSession(event.sessionId, taken.text, []);
      if (!accepted) {
        deps.note(event.sessionId, wakeNote("the message was not sent"));
      }
    } catch (error) {
      deps.note(event.sessionId, wakeNote(reasonOf(error)));
    }
  }
}

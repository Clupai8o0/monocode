import type { PrCard } from "../data/prWatchApi";

/** A card as the window shows it. How long `note` lasts is its `PrNoteUntil`. */
export type PrCardRow = PrCard & { note?: string };

/**
 * When a note leaves its card: at the next poll that succeeds, when the
 * chat's wake no longer waits, or when the card is watched again or gone.
 */
export type PrNoteUntil = "poll" | "wake" | "watch";

const fields = [
  "sessionId",
  "repo",
  "number",
  "title",
  "url",
  "state",
  "passed",
  "failed",
  "pending",
  "watching",
  "wakes",
  "polledAt",
] as const;

let cards: readonly PrCardRow[] = [];
const notes = new Map<string, { text: string; until: PrNoteUntil }>();
const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapshot(): readonly PrCardRow[] {
  return cards;
}

export function prCardOf(sessionId: string): PrCardRow | undefined {
  return cards.find((card) => card.sessionId === sessionId);
}

/** Shown on the card until `until` says it goes. */
export function setPrCardNote(sessionId: string, note: string, until: PrNoteUntil = "poll") {
  const text = note.trim();
  const old = notes.get(sessionId);
  if (!text || (old?.text === text && old.until === until)) {
    return;
  }
  notes.set(sessionId, { text, until });
  publishPrCards(cards);
}

/**
 * The cards of a poll that succeeded. `waking` holds the chats whose wake
 * still waits. Notes whose time is over go; a failed poll leaves them all.
 */
export function publishPolledPrCards(next: readonly PrCard[], waking: ReadonlySet<string>) {
  for (const [sessionId, note] of notes) {
    const card = next.find((row) => row.sessionId === sessionId);
    const stays =
      (note.until === "wake" && waking.has(sessionId)) ||
      (note.until === "watch" && card !== undefined && !card.watching);
    if (!stays) {
      notes.delete(sessionId);
    }
  }
  publishPrCards(next);
}

/** Drops every note. */
export function clearPrCardNotes() {
  if (notes.size === 0) {
    return;
  }
  notes.clear();
  publishPrCards(cards);
}

export function publishPrCards(next: readonly PrCard[]) {
  const stamped = stampNotes(next);
  if (sameCards(cards, stamped)) {
    return;
  }
  cards = stamped;
  for (const listener of listeners) {
    listener();
  }
}

function stampNotes(next: readonly PrCard[]): PrCardRow[] {
  return next.map((card) => {
    const row = card as PrCardRow;
    const note = notes.get(row.sessionId)?.text;
    if (!note) {
      if (row.note === undefined) {
        return row;
      }
      const rest: PrCardRow = { ...row };
      delete rest.note;
      return rest;
    }
    if (row.note === note) {
      return row;
    }
    return { ...row, note };
  });
}

let started = 0;
let landed = 0;

/**
 * Starts a read of the cards and gives back where its answer goes. The answer
 * is dropped when a newer read has already answered, or something was saved
 * here after this read started.
 */
export function startPrCardsRead(): (next: readonly PrCard[]) => void {
  started += 1;
  const mine = started;
  return (next) => {
    if (mine > landed) {
      landed = mine;
      publishPrCards(next);
    }
  };
}

/** A change made here (the Watch switch). Reads already on their way are dropped. */
export function savePrCards(
  change: (current: readonly PrCard[]) => readonly PrCard[],
) {
  landed = started;
  publishPrCards(change(cards));
}

function sameCards(left: readonly PrCard[], right: readonly PrCard[]): boolean {
  if (left.length !== right.length) {
    return false;
  }
  for (let index = 0; index < left.length; index += 1) {
    if (!sameCard(left[index]!, right[index]!)) {
      return false;
    }
  }
  return true;
}

function sameCard(left: PrCardRow, right: PrCardRow): boolean {
  for (const field of fields) {
    if (left[field] !== right[field]) {
      return false;
    }
  }
  return left.note === right.note;
}

import type { PrCard } from "../data/prWatchApi";

/** A card as the window shows it. `note` lasts until the next poll that succeeds. */
export type PrCardRow = PrCard & { note?: string };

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
const notes = new Map<string, string>();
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

/** Shown on the card until the next poll that succeeds. */
export function setPrCardNote(sessionId: string, note: string) {
  const text = note.trim();
  if (!text || notes.get(sessionId) === text) {
    return;
  }
  notes.set(sessionId, text);
  publishPrCards(cards);
}

/** A successful poll drops every note. A failed poll leaves them. */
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
    const note = notes.get(row.sessionId);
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

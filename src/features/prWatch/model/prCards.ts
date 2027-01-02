import type { PrCard } from "../data/prWatchApi";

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

let cards: readonly PrCard[] = [];
const listeners = new Set<() => void>();

export function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function getSnapshot(): readonly PrCard[] {
  return cards;
}

export function prCardOf(sessionId: string): PrCard | undefined {
  return cards.find((card) => card.sessionId === sessionId);
}

export function publishPrCards(next: readonly PrCard[]) {
  if (sameCards(cards, next)) {
    return;
  }
  cards = next.slice();
  for (const listener of listeners) {
    listener();
  }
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

function sameCard(left: PrCard, right: PrCard): boolean {
  for (const field of fields) {
    if (left[field] !== right[field]) {
      return false;
    }
  }
  return true;
}

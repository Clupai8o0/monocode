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

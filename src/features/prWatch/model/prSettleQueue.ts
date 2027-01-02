import type { PrEvent } from "../data/prWatchApi";

const listeners = new Set<(event: PrEvent) => void>();

/** A merged or closed pull request. With no listener it is dropped: the next
 * poll brings it again. */
export function offerPrSettle(event: PrEvent): void {
  for (const listener of [...listeners]) {
    listener(event);
  }
}

export function subscribePrSettle(listener: (event: PrEvent) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

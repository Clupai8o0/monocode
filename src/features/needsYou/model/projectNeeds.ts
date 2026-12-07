import { useCallback, useSyncExternalStore } from "react";
import { sameProjectPath } from "../../projects/model/recents";

/**
 * Slot 5: needs-you counts per project, published by `useNeedsYou` so any
 * project row (rail, spaces, menus) can read its own count without the map
 * being passed down every layer.
 */

let counts: ReadonlyMap<string, number> = new Map();
const listeners = new Set<() => void>();

export function publishProjectNeeds(next: ReadonlyMap<string, number>): void {
  if (next === counts) return;
  counts = next;
  for (const listener of [...listeners]) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Distinct sessions in this project that need the user. */
export function projectNeedsCount(
  map: ReadonlyMap<string, number>,
  path: string,
): number {
  let total = 0;
  for (const [other, count] of map) {
    if (sameProjectPath(path, other)) total += count;
  }
  return total;
}

export function useProjectNeeds(path: string): number {
  const read = useCallback(() => projectNeedsCount(counts, path), [path]);
  return useSyncExternalStore(subscribe, read);
}

/**
 * Cases the user cleared from the bell's list. A cleared case stays out of
 * every needs-you surface (row, Dock badge, list) for as long as it stands;
 * once it ends it is forgotten, so the same kind of case lights up again
 * later. Kept for this run only: after a restart a queue that is still
 * paused shows once more.
 *
 * Approvals and questions cannot be cleared: an agent is waiting on them.
 */
import type { NeedsItem, NeedsKind } from "./needsYou";

export const CLEARABLE_KINDS: ReadonlySet<NeedsKind> = new Set([
  "failed",
  "limit",
  "held",
]);

let keys: ReadonlySet<string> = new Set();
const listeners = new Set<() => void>();

function publish(next: ReadonlySet<string>): void {
  keys = next;
  for (const listener of [...listeners]) listener();
}

export function clearedNeeds(): ReadonlySet<string> {
  return keys;
}

export function subscribeClearedNeeds(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Clears every clearable case in `items`; the rest stay. */
export function clearNeeds(items: readonly NeedsItem[]): void {
  const fresh = items
    .filter((item) => CLEARABLE_KINDS.has(item.kind) && !keys.has(item.key))
    .map((item) => item.key);
  if (fresh.length === 0) return;
  publish(new Set([...keys, ...fresh]));
}

/** Forgets cleared cases that no longer stand (`live`: every current key). */
export function keepClearedNeeds(live: ReadonlySet<string>): void {
  if (keys.size === 0) return;
  const kept = [...keys].filter((key) => live.has(key));
  if (kept.length === keys.size) return;
  publish(new Set(kept));
}

/** The items still showing after the user's clears. */
export function withoutCleared(
  items: readonly NeedsItem[],
  cleared: ReadonlySet<string>,
): readonly NeedsItem[] {
  if (cleared.size === 0) return items;
  const shown = items.filter((item) => !cleared.has(item.key));
  return shown.length === items.length ? items : shown;
}

/** Tests only. */
export function resetClearedNeedsForTest(): void {
  keys = new Set();
}

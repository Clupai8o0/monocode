import { useCallback, useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import { sameProjectPath } from "../../projects/model/recents";
import type { NeedsItem } from "./needsYou";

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

const empty: readonly NeedsItem[] = [];
let items: readonly NeedsItem[] = empty;
const snapshots = new Map<string, readonly NeedsItem[]>();
const itemListeners = new Set<() => void>();

function subscribeItems(listener: () => void) {
  itemListeners.add(listener);
  return () => itemListeners.delete(listener);
}

function sameItem(a: NeedsItem, b: NeedsItem) {
  return (
    a.key === b.key &&
    a.kind === b.kind &&
    a.sessionId === b.sessionId &&
    a.requestId === b.requestId &&
    a.projectPath === b.projectPath
  );
}

function refreshProject(project: string): readonly NeedsItem[] {
  const rows = items.filter((item) =>
    sameProjectPath(project, item.projectPath),
  );
  if (!rows.length) {
    snapshots.delete(project);
    return empty;
  }
  // A change in another project rebuilds every case in useNeedsYou.
  const previous = snapshots.get(project);
  if (
    previous?.length === rows.length &&
    rows.every((item, index) => sameItem(item, previous[index]))
  ) {
    return previous;
  }
  snapshots.set(project, rows);
  return rows;
}

/** Every needs-you case right now, for callers outside React. */
export function needsItemsNow(): readonly NeedsItem[]
{
  return items;
}

export function publishNeedsItems(next: readonly NeedsItem[]): void {
  if (items === next) return;
  items = next;
  for (const project of snapshots.keys()) refreshProject(project);
  for (const listener of [...itemListeners]) listener();
}

export function useProjectNeedsItems(project: string): readonly NeedsItem[] {
  const key = pathKey(project);
  const read = useCallback(
    () => snapshots.get(key) ?? refreshProject(key),
    [key],
  );
  return useSyncExternalStore(subscribeItems, read, read);
}

import { useEffect, useRef, useSyncExternalStore } from "react";
import { pathKey } from "../../../shared/lib/paths";
import {
  loadProjectRailSort,
  subscribeProjectRailSort,
} from "../../settings/model/settings";
import type { RecentProject } from "./recents";

const KEY = "monocode.projectLastUsed";
const MAX = 200;

/** Last run start or finish per project on this computer, seeded at first open. */
export type ProjectUse = Readonly<Record<string, number>>;

const listeners = new Set<() => void>();
let cached: { raw: string | null; use: ProjectUse } = { raw: null, use: {} };

function newest(entries: [string, number][]) {
  if (entries.length <= MAX) return entries;
  return entries.sort(([, a], [, b]) => b - a).slice(0, MAX);
}

function parse(raw: string | null): ProjectUse {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const entries = Object.entries(parsed).filter(([, at]) => Number.isFinite(at));
    return Object.fromEntries(newest(entries));
  } catch {
    return {};
  }
}

/** useSyncExternalStore needs the same snapshot until the stored value changes. */
export function loadProjectUse(): ProjectUse {
  let raw: string | null = null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    // Unavailable storage falls back to opening times.
  }
  if (raw !== cached.raw) cached = { raw, use: parse(raw) };
  return cached.use;
}

function update(edit: (next: Record<string, number>) => void): void {
  const previous = loadProjectUse();
  const next = { ...previous };
  edit(next);
  const entries = newest(Object.entries(next));
  if (
    entries.length === Object.keys(previous).length &&
    entries.every(([key, at]) => previous[key] === at)
  ) {
    return;
  }

  try {
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    return; // private mode / quota
  }
  for (const listener of listeners) listener();
}

export function markProjectsUsed(
  paths: readonly string[],
  now: number = Date.now(),
): void {
  if (!paths.length || !Number.isFinite(now)) return;
  update((next) => {
    for (const path of paths) next[pathKey(path)] = now;
  });
}

/** Later opens are just navigation and must not change the rail order. */
export function seedProjectUse(projects: readonly RecentProject[]): void {
  update((next) => {
    for (const { path, openedAt } of projects) {
      if (openedAt > 0 && Number.isFinite(openedAt)) {
        next[pathKey(path)] ??= openedAt;
      }
    }
  });
}

export function moveProjectUse(from: string, to: string): void {
  const source = pathKey(from);
  const target = pathKey(to);
  if (source === target) return;
  update((next) => {
    const at = next[source];
    if (at == null) return;
    next[target] = Math.max(at, next[target] ?? at);
    delete next[source];
  });
}

export function dropProjectUse(path: string): void {
  update((next) => {
    delete next[pathKey(path)];
  });
}

export function subscribeProjectUse(listener: () => void): () => void {
  const onStorage = (event: StorageEvent) => {
    if (event.key === KEY || event.key === null) listener();
  };
  listeners.add(listener);
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

export function useProjectUse(): ProjectUse {
  return useSyncExternalStore(
    subscribeProjectUse,
    loadProjectUse,
    loadProjectUse,
  );
}

/** A null snapshot leaves the saved rail order intact. */
export function useRailProjectUse(): ProjectUse | null {
  const sort = useSyncExternalStore(
    subscribeProjectRailSort,
    loadProjectRailSort,
    loadProjectRailSort,
  );
  const liveUse = useProjectUse();
  return sort === "manual" ? null : liveUse;
}

export function useProjectUseTracking(
  busyPaths: readonly string[],
  recents: readonly RecentProject[],
): void {
  useEffect(() => seedProjectUse(recents), [recents]);

  // Per busy project: how many runs it has, and whether it was ever listed
  // while they ran. A run can outlive its rail entry, or belong to a project
  // unseen in this window.
  const previous = useRef<Map<string, { runs: number; listed: boolean }> | null>(null);
  useEffect(() => {
    const before = previous.current;
    const listed = new Set(recents.map(({ path }) => pathKey(path)));
    const busy = new Map<string, { runs: number; listed: boolean }>();
    for (const path of busyPaths) {
      const key = pathKey(path);
      const seen = busy.get(key);
      busy.set(key, {
        runs: (seen?.runs ?? 0) + 1,
        listed: listed.has(key) || before?.get(key)?.listed === true,
      });
    }
    previous.current = busy;
    // A run already active when the window opened isn't a new start.
    if (!before) return;
    // Don't undo an archive, deletion or eviction when one of its runs moves.
    const removed = (key: string, wasListed: boolean) =>
      wasListed && !listed.has(key) && loadProjectUse()[key] == null;
    const changed: string[] = [];
    // Run counts of projects that left the rail with their runs: an archive
    // whose last run ended, or the old path of a rename.
    const gone: number[] = [];
    for (const [key, { runs, listed: wasListed }] of before) {
      if (busy.has(key)) continue;
      if (removed(key, wasListed)) {
        gone.push(runs);
      } else {
        changed.push(key);
      }
    }
    for (const [key, { runs }] of busy) {
      const was = before.get(key);
      if (was) {
        // A second run starting or ending in a busy project is a use too.
        if (was.runs !== runs && !removed(key, was.listed)) changed.push(key);
        continue;
      }
      // A rename carries the stamp and the runs to the new path: not a use.
      const renamed = gone.indexOf(runs);
      if (renamed >= 0 && loadProjectUse()[key] != null) {
        gone.splice(renamed, 1);
        continue;
      }
      changed.push(key);
    }
    markProjectsUsed(changed);
  }, [busyPaths, recents]);
}

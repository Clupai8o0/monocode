import { useCallback, useSyncExternalStore } from "react";
import { subscribeGitChanged } from "../../../platform/tauri/fs";
import { pathKey } from "../../../shared/lib/paths";
import { listWorktrees, type Worktrees } from "../model/worktrees";

type Snapshot = { data?: Worktrees; error?: string };
type Entry = {
  cwd: string;
  status?: "all";
  snapshot: Snapshot;
  listeners: Set<() => void>;
  inFlight?: Promise<boolean>;
  invalidated: boolean;
  stop?: () => void;
};

const EMPTY: Snapshot = {};
const entries = new Map<string, Entry>();

function entryFor(cwd: string, status?: "all"): Entry {
  const key = `${status ?? ""}\0${pathKey(cwd)}`;
  let entry = entries.get(key);
  if (!entry) {
    entry = {
      cwd,
      status,
      snapshot: EMPTY,
      listeners: new Set(),
      invalidated: false,
    };
    entries.set(key, entry);
  }
  return entry;
}

function publish(entry: Entry, snapshot: Snapshot) {
  entry.snapshot = snapshot;
  for (const listener of entry.listeners) listener();
}

function load(entry: Entry, invalidated = false): Promise<boolean> {
  if (entry.inFlight) {
    // A Git mutation during a read needs a follow-up; repeated focus/open
    // events can share the request already in progress.
    entry.invalidated ||= invalidated;
    return entry.inFlight;
  }
  entry.inFlight = (async () => {
    let loaded = false;
    try {
      const data = entry.status
        ? await listWorktrees(entry.cwd, entry.status)
        : await listWorktrees(entry.cwd);
      // Most reloads find nothing new; don't re-render every picker for those.
      if (
        entry.snapshot.error !== undefined ||
        JSON.stringify(entry.snapshot.data) !== JSON.stringify(data)
      ) {
        publish(entry, { data });
      }
      loaded = true;
    } catch (error) {
      // A background failure must not replace a usable list with a loading or
      // error screen. The caller can still surface the error beside the list.
      publish(entry, { ...entry.snapshot, error: String(error) });
    }
    entry.inFlight = undefined;
    if (entry.invalidated) {
      entry.invalidated = false;
      return load(entry);
    }
    return loaded;
  })();
  return entry.inFlight;
}

function start(entry: Entry) {
  void load(entry);
  const resume = () => {
    if (!document.hidden) void load(entry);
  };
  const unsubscribe = subscribeGitChanged(() => {
    if (!document.hidden) void load(entry, true);
  }, entry.cwd);
  window.addEventListener("focus", resume);
  document.addEventListener("visibilitychange", resume);
  entry.stop = () => {
    unsubscribe();
    window.removeEventListener("focus", resume);
    document.removeEventListener("visibilitychange", resume);
  };
}

/** Revalidation keeps the last successful list for each status mode across unmounts. */
export function useProjectWorktrees(
  cwd: string,
  enabled = true,
  status?: "all",
) {
  const entry =
    enabled && cwd && cwd !== "~" ? entryFor(cwd, status) : undefined;
  const subscribe = useCallback(
    (listener: () => void) => {
      if (!entry) return () => {};
      entry.listeners.add(listener);
      if (entry.listeners.size === 1) start(entry);
      return () => {
        entry.listeners.delete(listener);
        if (entry.listeners.size === 0) {
          entry.stop?.();
          entry.stop = undefined;
        }
      };
    },
    [entry],
  );
  const getSnapshot = useCallback(() => entry?.snapshot ?? EMPTY, [entry]);
  const refresh = useCallback(() => {
    return entry ? load(entry, true) : Promise.resolve(false);
  }, [entry]);
  return {
    ...useSyncExternalStore(subscribe, getSnapshot, getSnapshot),
    refresh,
  };
}

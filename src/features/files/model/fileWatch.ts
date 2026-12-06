import { invoke as invokeLocal } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { report } from "../../../platform/errors/report";
import { statFiles } from "../../../platform/tauri/fs";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { powerSaving, subscribePower } from "../../power/model/powerMode";
import { editorPathsEqual } from "../../search/model/search";

const LOCAL_POLL_MS = 5000;
const REMOTE_POLL_MS = 1500;
const WATCH_RETRY_MS = 1000;
const MAX_WATCH_RETRIES = 3;
let watchRetries = 0;
// Power saving polls remote files less often (spec: slot 4).
const REMOTE_SAVING_POLL_MS = 5000;

export type FileWatchBackend = {
  setWatched: (paths: string[]) => Promise<void>;
  listenChanges: (onPaths: (paths: string[]) => void) => Promise<() => void>;
};

const hasTauri = () =>
  typeof window !== "undefined" && "__TAURI_INTERNALS__" in (window as object);

const defaultBackend: FileWatchBackend = {
  setWatched: async (paths) => {
    if (!hasTauri()) return;
    await invokeLocal("editor_watch_set", { paths });
  },
  listenChanges: async (onPaths) => {
    if (!hasTauri()) return () => {};
    return listen<{ paths: string[] }>("editor-files-changed", (event) =>
      onPaths(event.payload.paths),
    );
  },
};

let backend: FileWatchBackend = defaultBackend;

/** Tests only: replace the Tauri calls. Pass nothing to restore the default. */
export function setFileWatchBackend(next?: FileWatchBackend) {
  backend = next ?? defaultBackend;
  listening = false;
  syncQueued = false;
  lastSent = null;
}

let listening = false;
let syncQueued = false;
let lastSent: string | null = null;

const isRemote = (path: string) => path.startsWith(REMOTE_PATH_PREFIX);

function ensureListening() {
  if (listening) return;
  listening = true;
  backend
    // Notify now and let the next poll take the new mtime as its baseline,
    // so the same change is not reported twice.
    .listenChanges((paths) => invalidateWatchedFiles(paths))
    .catch((error) => report(error, "fileWatch.editor-files-changed"));
}

function scheduleWatchedSync() {
  rearmTimer();
  if (syncQueued) return;
  syncQueued = true;
  queueMicrotask(() => {
    syncQueued = false;
    const paths = [...listeners.keys()].filter((path) => !isRemote(path));
    const key = JSON.stringify(paths);
    if (key === lastSent) return;
    lastSent = key;
    backend.setWatched(paths).then(
      () => {
        watchRetries = 0;
      },
      (error) => {
        // Send the set again (a few times, then on the next change) instead
        // of trusting this one.
        if (lastSent === key) {
          lastSent = null;
          if (watchRetries < MAX_WATCH_RETRIES) {
            watchRetries += 1;
            setTimeout(scheduleWatchedSync, WATCH_RETRY_MS);
          }
        }
        report(error, "fileWatch.editor_watch_set");
      },
    );
  });
}

let timer: ReturnType<typeof setInterval> | null = null;
let timerMs = 0;
let lastLocalPoll = 0;

function wantedInterval(): number {
  if (listeners.size === 0) return 0;
  if (typeof document !== "undefined" && document.hidden) return 0;
  const keys = [...listeners.keys()];
  const remote = keys.some(isRemote);
  const local = keys.some((path) => !isRemote(path)) && !powerSaving();
  if (remote) return powerSaving() ? REMOTE_SAVING_POLL_MS : REMOTE_POLL_MS;
  return local ? LOCAL_POLL_MS : 0;
}

function rearmTimer() {
  const ms = wantedInterval();
  if (ms === timerMs && (ms === 0) === (timer === null)) return;
  if (timer) clearInterval(timer);
  timer = null;
  timerMs = ms;
  if (ms > 0) timer = setInterval(backupTick, ms);
}

function backupTick() {
  if (typeof document !== "undefined" && document.hidden) return;
  const now = Date.now();
  const localDue = !powerSaving() && now - lastLocalPoll >= LOCAL_POLL_MS - timerMs / 2;
  const paths = [...listeners.keys()].filter((path) => isRemote(path) || localDue);
  if (localDue) lastLocalPoll = now;
  if (paths.length > 0) void poll(paths);
}

subscribePower(rearmTimer);

const MAX_PATHS = 64;

type Listener = () => void;

const listeners = new Map<string, Set<Listener>>();
const mtimes = new Map<string, number | null | undefined>();
const unobserved = new Set<string>();
let inFlight = false;
let queued: string[] | "all" | null = null;

/** Watch a currently open file and reconcile it after the first mtime sample. */
export function watchFile(path: string, onChange: Listener): () => void {
  let set = listeners.get(path);
  if (!set) {
    set = new Set();
    listeners.set(path, set);
    mtimes.set(path, undefined);
    unobserved.add(path);
    ensureListening();
    scheduleWatchedSync();
  }
  set.add(onChange);
  if (typeof document === "undefined" || !document.hidden) {
    void poll([path]);
  }
  return () => {
    set.delete(onChange);
    if (set.size > 0) return;
    listeners.delete(path);
    mtimes.delete(path);
    unobserved.delete(path);
    scheduleWatchedSync();
  };
}

/** Re-stat watched paths now (agent edit / shell / window focus). */
export function nudgeWatchedFiles(paths?: string[]) {
  if (listeners.size === 0) return;
  if (typeof document !== "undefined" && document.hidden) return;
  const watched = watchedPaths(paths);
  if (watched.length > 0) void poll(paths ? watched : "all");
}

/**
 * Reload open editors even when mtime looks unchanged (git restore can
 * rewrite a file in the same second as the last save).
 */
export function invalidateWatchedFiles(paths?: string[]) {
  if (listeners.size === 0) return;
  const watched = watchedPaths(paths);
  for (const path of watched) {
    mtimes.set(path, undefined);
    // The direct notification below already reconciles the editor. The poll
    // only needs to establish its new baseline, not notify a second time.
    unobserved.delete(path);
    listeners.get(path)?.forEach((listener) => listener());
  }
  if (
    watched.length > 0 &&
    (typeof document === "undefined" || !document.hidden)
  ) {
    void poll(paths ? watched : "all");
  }
}

function watchedPaths(paths?: string[]): string[] {
  if (!paths) return [...listeners.keys()];
  const watched: string[] = [];
  for (const path of paths) {
    for (const key of listeners.keys()) {
      if (editorPathsEqual(key, path) && !watched.includes(key)) {
        watched.push(key);
      }
    }
  }
  return watched;
}

/** Update the mtime baseline after our own save so we do not reload it. */
export async function syncWatchedMtime(path: string): Promise<void> {
  if (!listeners.has(path)) return;
  try {
    const [stat] = await statFiles([path]);
    if (stat && listeners.has(path)) {
      mtimes.set(path, stat.mtimeMs);
      unobserved.delete(path);
    }
  } catch {
    /* next nudge will retry */
  }
}

async function poll(paths: string[] | "all") {
  if (inFlight) {
    if (paths === "all" || queued === "all") {
      queued = "all";
      return;
    }
    const next = queued == null ? [...paths] : [...queued, ...paths];
    queued = [...new Set(next)];
    return;
  }

  const list =
    paths === "all"
      ? [...listeners.keys()]
      : paths.filter((path) => listeners.has(path));
  if (list.length === 0) return;

  inFlight = true;
  try {
    for (let i = 0; i < list.length; i += MAX_PATHS) {
      const batch = list.slice(i, i + MAX_PATHS);
      const stats = await statFiles(batch);
      for (const stat of stats) {
        if (!listeners.has(stat.path)) continue;
        const previous = mtimes.get(stat.path);
        const firstObservation = unobserved.delete(stat.path);
        mtimes.set(stat.path, stat.mtimeMs);
        // The file may have changed after its initial read but before the
        // watcher established this baseline. Reconcile on the first sample so
        // that race cannot leave an open editor permanently stale.
        if (
          !firstObservation &&
          (previous === undefined || previous === stat.mtimeMs)
        )
          continue;
        listeners.get(stat.path)?.forEach((listener) => listener());
      }
    }
  } catch {
    /* next nudge will retry */
  } finally {
    inFlight = false;
    const next = queued;
    queued = null;
    if (next) void poll(next === "all" ? "all" : next);
  }
}

if (typeof document !== "undefined") {
  window.addEventListener("focus", () => {
    if (!document.hidden) nudgeWatchedFiles();
  });
  document.addEventListener("visibilitychange", () => {
    rearmTimer();
    if (!document.hidden) nudgeWatchedFiles();
  });
}

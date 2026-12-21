import { useEffect, useSyncExternalStore } from "react";
import { subscribeMonos } from "../../monos/model/mono";
import { SOUL_CHANGED } from "../../monos/model/monoFiles";
import { loadRecents, subscribeArchivedProjects, subscribeProjectPathsChanged, type RecentProject } from "../../projects/model/recents";
import {
  loadCollapsedProjectRailMode, loadProjectRailSort,
  type CollapsedProjectRailMode, type ProjectRailSort,
} from "../../settings/model/settings";
import { subscribePreferenceWrites } from "../../settings/model/storageFlags";
import { subscribeFeatures } from "../../switches/model/featureSwitches";
import { storageSnapshot, watchedKeys } from "./local";
import { syncOnce } from "./sync";

const KEY = "monocode.sync";
const CONFIG = "monocode:sync-config";
const STATUS = "monocode:sync-status";
const NOW = "monocode:sync-now";
const baseline = (hub: string) => KEY + ".checkpoint." + hub;
type Status = { machineId: string; enabled: boolean; lastSynced?: number; error?: string };
let busy = false;

function stored() {
  try {
    return localStorage.getItem(KEY) ?? "";
  } catch {
    return "";
  }
}

export function syncStatus(): Status {
  try {
    const value = JSON.parse(stored());
    if (typeof value?.machineId === "string" && typeof value.enabled === "boolean") return value;
  } catch {
    // Missing or corrupt opt-in always means off.
  }
  return { machineId: "", enabled: false };
}

function publish(status: Status) {
  localStorage.setItem(KEY, JSON.stringify(status));
  window.dispatchEvent(new Event(STATUS));
}

export function configureSync(machineId: string, enabled: boolean) {
  const current = syncStatus();
  publish({ ...(current.machineId === machineId ? current : {}), machineId, enabled: !!machineId && enabled });
  window.dispatchEvent(new Event(CONFIG));
}

export function syncNow() {
  window.dispatchEvent(new Event(NOW));
}

function subscribe(listener: () => void) {
  window.addEventListener(STATUS, listener);
  window.addEventListener("storage", listener);
  return () => {
    window.removeEventListener(STATUS, listener);
    window.removeEventListener("storage", listener);
  };
}

export function useSyncStatus() {
  useSyncExternalStore(subscribe, () => String(busy) + stored());
  return { ...syncStatus(), busy };
}

function message(error: unknown) {
  const text = String(error);
  if (/unsupported host method/i.test(text)) return "Update MonoCode on the hub to use sync.";
  if (/2 MB|too large/i.test(text)) return "The profile exceeds 2 MB. Shorten the Mono instructions and try again.";
  if (/Invalid sync|SyntaxError/.test(text)) return "The hub returned an unreadable profile. Check its version.";
  if (/Unsafe sync/.test(text)) return "Check your groups and Mono instructions for client names, private paths or unsupported values.";
  if (/conflict|Local settings changed/i.test(text)) return "The profile changed during sync. Try again.";
  if (/Could not save|QuotaExceeded/.test(text)) return "Couldn’t save changes on this desktop. Check available storage.";
  if (/no longer connected|revoked/i.test(text)) return "Pair the hub again in Connections.";
  return "Couldn’t sync. Check that the hub is online and try again.";
}

export function startSync(refresh: () => void) {
  let stop = () => {};
  const start = () => {
    stop();
    const { machineId, enabled } = syncStatus();
    if (!machineId || !enabled) return;
    let active = true;
    let running = false;
    let pending = false;
    let lastPull = 0;
    let soulRevision = 0;
    let snapshot = storageSnapshot();
    let timer: ReturnType<typeof setTimeout>;

    const run = async () => {
      if (!active) return;
      if (running) {
        pending = true;
        return;
      }
      clearTimeout(timer);
      running = busy = true;
      lastPull = Date.now();
      const startedWith = soulRevision;
      window.dispatchEvent(new Event(STATUS));
      try {
        const base = JSON.parse(localStorage.getItem(baseline(machineId)) ?? "null");
        const saved = await syncOnce(machineId, base, () => active, () => {
          // Pulling through stores emits the same events as user edits.
          // Discard those immediately, before asynchronous checkpoint hashing.
          if (startedWith === soulRevision) clearTimeout(timer);
          snapshot = storageSnapshot();
        });
        if (!active) return;
        localStorage.setItem(baseline(machineId), JSON.stringify(saved));
        publish({ machineId, enabled, lastSynced: Date.now() });
        refresh();
      } catch (error) {
        if (active) {
          try {
            publish({ ...syncStatus(), error: message(error) });
          } catch {
            // Local storage is unavailable. Leave the workspace usable.
          }
        }
      } finally {
        if (active) {
          running = busy = false;
          window.dispatchEvent(new Event(STATUS));
          if (pending) {
            pending = false;
            void run();
          }
        }
      }
    };
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(run, 5_000);
    };
    const detect = () => {
      const current = storageSnapshot();
      if (snapshot === current) return;
      snapshot = current;
      schedule();
    };
    const focus = () => {
      if (Date.now() - lastPull >= 60_000) void run();
    };
    const monos = subscribeMonos(detect);
    const projects = subscribeProjectPathsChanged(detect);
    const archive = subscribeArchivedProjects(detect);
    const features = subscribeFeatures(detect);
    const otherWindow = (event: StorageEvent) => {
      if (event.key && watchedKeys.includes(event.key)) detect();
    };
    window.addEventListener("storage", otherWindow);
    const preferences = subscribePreferenceWrites(key => {
      if (watchedKeys.includes(key)) detect();
    });
    const soulChanged = () => {
      soulRevision++;
      schedule();
    };
    window.addEventListener(SOUL_CHANGED, soulChanged);
    window.addEventListener("focus", focus);
    window.addEventListener(NOW, run);
    timer = setTimeout(run, 0);
    stop = () => {
      active = busy = false;
      clearTimeout(timer);
      archive();
      features();
      monos();
      projects();
      window.removeEventListener("storage", otherWindow);
      preferences();
      window.removeEventListener(SOUL_CHANGED, soulChanged);
      window.removeEventListener("focus", focus);
      window.removeEventListener(NOW, run);
    };
  };
  const storage = (event: StorageEvent) => {
    if (event.key !== KEY && event.key !== null) return;
    const status = syncStatus();
    if (status.machineId !== current.machineId || status.enabled !== current.enabled) configure();
  };
  let current = syncStatus();
  const configure = () => {
    current = syncStatus();
    start();
  };
  start();
  window.addEventListener(CONFIG, configure);
  window.addEventListener("storage", storage);
  return () => {
    stop();
    window.removeEventListener(CONFIG, configure);
    window.removeEventListener("storage", storage);
  };
}

export function useSettingsSync(
  setRecents: (projects: RecentProject[]) => void,
  setRailMode: (mode: CollapsedProjectRailMode) => void,
  setRailSort: (sort: ProjectRailSort) => void,
) {
  useEffect(() => startSync(() => {
    setRecents(loadRecents());
    setRailMode(loadCollapsedProjectRailMode());
    setRailSort(loadProjectRailSort());
  }), [setRecents, setRailMode, setRailSort]);
}

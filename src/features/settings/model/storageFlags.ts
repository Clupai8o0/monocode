import { afterStorageWrite } from "../../../shared/lib/storageBatch";

// The browser only sends storage events to other windows.
const listeners = new Set<(key: string) => void>();

export function subscribePreferenceWrites(listener: (key: string) => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function writePreference(key: string, value: string | null) {
  if (value === null) localStorage.removeItem(key);
  else localStorage.setItem(key, value);
  afterStorageWrite(() => {
    for (const listener of listeners) listener(key);
  });
}

export function readFlag(key: string): boolean | null {
  try {
    const raw = localStorage.getItem(key);
    if (raw == null) return null;
    return raw === "1" || raw === "true";
  } catch {
    return null;
  }
}

export function writeFlag(key: string, value: boolean) {
  try {
    writePreference(key, value ? "1" : "0");
  } catch {
    // private mode / quota
  }
}

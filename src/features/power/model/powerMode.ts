import { useSyncExternalStore } from "react";

export type PowerMode = "follow" | "always" | "never";
export const POWER_MODE_KEY = "monocode.powerMode";
export const POWER_MODE_DEFAULT: PowerMode = "follow";
export const POWER_SAVING_CHANGE_EVENT = "monocode:powersavingchange";
export type PowerState = {
  mode: PowerMode;
  systemLowPower: boolean;
  saving: boolean;
};

const VALID_MODES: readonly PowerMode[] = ["follow", "always", "never"];

function isPowerMode(value: string): value is PowerMode {
  return (VALID_MODES as readonly string[]).includes(value);
}

function computeSaving(mode: PowerMode, systemLowPower: boolean): boolean {
  return mode === "always" || (mode === "follow" && systemLowPower);
}

function readStoredMode(): PowerMode {
  if (typeof localStorage === "undefined") {
    return POWER_MODE_DEFAULT;
  }
  try {
    const raw = localStorage.getItem(POWER_MODE_KEY);
    if (raw === null) {
      return POWER_MODE_DEFAULT;
    }
    if (isPowerMode(raw)) {
      return raw;
    }
    return POWER_MODE_DEFAULT;
  } catch (error) {
    console.warn("[power] could not read mode from storage", error);
    return POWER_MODE_DEFAULT;
  }
}

function applyDataset(saving: boolean): void {
  if (typeof document === "undefined") {
    return;
  }
  if (saving) {
    document.documentElement.dataset.power = "saving";
  } else {
    delete document.documentElement.dataset.power;
  }
}

const listeners = new Set<() => void>();
let storageListenerCount = 0;

let state: PowerState = (() => {
  const mode = readStoredMode();
  const systemLowPower = false;
  const saving = computeSaving(mode, systemLowPower);
  applyDataset(saving);
  return { mode, systemLowPower, saving };
})();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

function replaceState(
  mode: PowerMode,
  systemLowPower: boolean,
  reason: string,
): void {
  const prev = state;
  const saving = computeSaving(mode, systemLowPower);
  if (
    mode === prev.mode &&
    systemLowPower === prev.systemLowPower &&
    saving === prev.saving
  ) {
    return;
  }
  const prevSaving = prev.saving;
  state = { mode, systemLowPower, saving };
  applyDataset(saving);
  // Every new state object is announced, so `useSyncExternalStore` never
  // reads a snapshot it was not told about (Settings shows the system state).
  if (typeof window !== "undefined") {
    window.dispatchEvent(
      new CustomEvent<PowerState>(POWER_SAVING_CHANGE_EVENT, {
        detail: state,
      }),
    );
  }
  notifyListeners();
  if (prevSaving !== saving) {
    console.info(`[power] saving ${saving ? "on" : "off"} (${reason})`);
  }
}

function onStorageEvent(storage: StorageEvent): void {
  if (storage.key !== POWER_MODE_KEY && storage.key !== null) {
    return;
  }
  const mode = readStoredMode();
  replaceState(mode, state.systemLowPower, `setting:${mode} (other window)`);
}

export function loadPowerMode(): PowerMode {
  return state.mode;
}

export function savePowerMode(mode: PowerMode): void {
  if (typeof localStorage !== "undefined") {
    try {
      localStorage.setItem(POWER_MODE_KEY, mode);
    } catch (error) {
      console.warn("[power] could not save mode to storage", error);
    }
  }
  replaceState(mode, state.systemLowPower, `setting:${mode}`);
}

export function setSystemLowPower(on: boolean, reason: string): void {
  replaceState(state.mode, on, reason);
}

export function powerState(): PowerState {
  return state;
}

export function powerSaving(): boolean {
  return state.saving;
}

export function subscribePower(listener: () => void): () => void {
  listeners.add(listener);
  if (typeof window !== "undefined") {
    if (storageListenerCount === 0) {
      window.addEventListener("storage", onStorageEvent);
    }
    storageListenerCount += 1;
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      storageListenerCount -= 1;
      if (storageListenerCount === 0) {
        window.removeEventListener("storage", onStorageEvent);
      }
    }
  };
}

export function usePowerState(): PowerState {
  return useSyncExternalStore(
    subscribePower,
    () => state,
    () => ({
      mode: POWER_MODE_DEFAULT,
      systemLowPower: false,
      saving: false,
    }),
  );
}

export function usePowerSaving(): boolean {
  return useSyncExternalStore(
    subscribePower,
    () => state.saving,
    () => false,
  );
}

export function powerInterval(ms: number): number {
  if (state.saving) {
    return Math.max(ms * 4, 10_000);
  }
  return ms;
}

export function powerClock(ms: number): number {
  if (state.saving) {
    if (ms <= 1_000) {
      return 5_000;
    }
    return ms * 4;
  }
  return ms;
}
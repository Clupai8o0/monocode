import { useSyncExternalStore } from "react";
import { isRecord, jsonStore } from "./storage";
import { LEARN_SETTINGS_DEFAULT, type LearnSettings } from "./types";

/** localStorage key holding the whole LearnSettings object as JSON. */
export const LEARN_SETTINGS_KEY = "monocode.learn.settings";
/** Fired on `window` after saveLearnSettings. */
export const LEARN_SETTINGS_CHANGE_EVENT = "monocode:learn-settings-change";

function settings(value: unknown): LearnSettings {
  const result = { ...LEARN_SETTINGS_DEFAULT };
  if (!isRecord(value)) {
    return result;
  }
  for (const key of ["folder", "currentPack", "hub", "notionDatabase"] as const) {
    if (typeof value[key] === "string") {
      result[key] = value[key];
    }
  }
  for (const key of ["companion", "seasonal", "room"] as const) {
    if (typeof value[key] === "boolean") {
      result[key] = value[key];
    }
  }
  const { companionStyle, talk, hemisphere, newPerDay } = value;
  if (companionStyle === "smooth" || companionStyle === "pixel") {
    result.companionStyle = companionStyle;
  }
  if (talk === "quiet" || talk === "sometimes" || talk === "often") {
    result.talk = talk;
  }
  if (hemisphere === "auto" || hemisphere === "north" || hemisphere === "south") {
    result.hemisphere = hemisphere;
  }
  if (typeof newPerDay === "number" && Number.isInteger(newPerDay) && newPerDay >= 0 && newPerDay <= 50) {
    result.newPerDay = newPerDay;
  }
  return result;
}

const store = jsonStore(LEARN_SETTINGS_KEY, settings);

/** Stored settings merged over the defaults; bad or missing fields fall back. */
export function loadLearnSettings(): LearnSettings {
  return store.read();
}

/** Merge a patch, store it, fire the change event. */
export function saveLearnSettings(patch: Partial<LearnSettings>): void {
  const next = settings({ ...loadLearnSettings(), ...patch });
  store.write(next);
  if (typeof window !== "undefined") {
    window.dispatchEvent(new CustomEvent(LEARN_SETTINGS_CHANGE_EVENT, { detail: next }));
  }
}

export function subscribeLearnSettings(onChange: () => void): () => void {
  return store.subscribe(onChange);
}

/** React hook over the three above (useSyncExternalStore, stable snapshot). */
export function useLearnSettings(): LearnSettings {
  return useSyncExternalStore(subscribeLearnSettings, loadLearnSettings, () => LEARN_SETTINGS_DEFAULT);
}

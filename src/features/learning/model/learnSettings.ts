// CONTRACT STUB, piece A fills the bodies. Keep every export and signature.
import { LEARN_SETTINGS_DEFAULT, type LearnSettings } from "./types";

/** localStorage key holding the whole LearnSettings object as JSON. */
export const LEARN_SETTINGS_KEY = "monocode.learn.settings";
/** Fired on `window` after saveLearnSettings. */
export const LEARN_SETTINGS_CHANGE_EVENT = "monocode:learn-settings-change";

/** Stored settings merged over the defaults; bad or missing fields fall back. */
export function loadLearnSettings(): LearnSettings {
  return LEARN_SETTINGS_DEFAULT;
}

/** Merge a patch, store it, fire the change event. */
export function saveLearnSettings(_patch: Partial<LearnSettings>): void {}

export function subscribeLearnSettings(_onChange: () => void): () => void {
  return () => {};
}

/** React hook over the three above (useSyncExternalStore, stable snapshot). */
export function useLearnSettings(): LearnSettings {
  return LEARN_SETTINGS_DEFAULT;
}

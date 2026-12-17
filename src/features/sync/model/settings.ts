import { invoke } from "@tauri-apps/api/core";
import { IS_MAC } from "../../../platform/tauri/platform";
import * as a from "../../settings/model/appearance";
import * as display from "../../settings/model/displayPrefs";
import * as settings from "../../settings/model/settings";
import { readFlag } from "../../settings/model/storageFlags";
import { loadSoundsEnabled, saveSoundsEnabled } from "../../settings/model/sounds";
import { applyUiScale, loadUiScale, saveUiScale } from "../../settings/model/uiScale";
import { isWorkspaceThemeId } from "../../settings/model/workspaceThemes";
import {
  FEATURES, readStoredOverrides, replaceFeatureOverrides,
} from "../../switches/model/featureSwitches";

type Preference = boolean | number | string | null | ReturnType<typeof readStoredOverrides>;
export type Preferences = Record<string, Preference>;
type Store = {
  load: () => Preference;
  valid: (value: unknown) => boolean;
  save: (value: Preference) => void;
};

function store<T extends Preference>(
  load: () => T,
  save: (value: T) => void,
  valid: Store["valid"],
  apply?: (value: T) => void,
): Store {
  return { load, valid, save(value) {
    if (!valid(value)) throw new Error("Invalid preference");
    save(value as T);
    apply?.(value as T);
  } };
}

const flag = (load: () => boolean, save: (v: boolean) => void, apply?: (v: boolean) => void) =>
  store(load, save, value => typeof value === "boolean", apply);
const number = (load: () => number, save: (v: number) => void, apply?: (v: number) => void) =>
  store(load, save, Number.isFinite, apply);
const oneOf = (...choices: string[]) => (value: unknown) =>
  typeof value === "string" && choices.includes(value);

// Only preferences with an explicit reader, validator and writer cross devices.
// No raw storage dumps, machine-specific paths or launch snapshots.
const stores: Record<string, Store> = {
  "monocode.composerRunner": flag(settings.loadComposerRunner, settings.saveComposerRunner),
  "monocode.followUpBehavior": store(settings.loadFollowUpBehavior, settings.saveFollowUpBehavior, oneOf("queue", "steer")),
  "monocode.modelControls": store(settings.loadModelControls, settings.saveModelControls, oneOf("menu", "beside")),
  "monocode.fileTabMode": store(settings.loadFileTabMode, settings.saveFileTabMode, oneOf("pane", "workspace")),
  "monocode.tabAnimationsEnabled": flag(settings.loadTabAnimationsEnabled, settings.saveTabAnimationsEnabled),
  "monocode.collapsedProjectRailMode": store(settings.loadCollapsedProjectRailMode, settings.saveCollapsedProjectRailMode, oneOf("compact", "hidden")),
  // The regular getter also gates Notes on this process's launch switches.
  "monocode.notesEnabled": flag(() => readFlag("monocode.notesEnabled") ?? settings.NOTES_ENABLED_DEFAULT, settings.saveNotesEnabled),
  "monocode.monosEnabled": flag(settings.loadMonosEnabled, settings.saveMonosEnabled),
  "monocode.liveAgentsEnabled": flag(settings.loadLiveAgentsEnabled, settings.saveLiveAgentsEnabled),
  "monocode.gridArcadeEnabled": flag(settings.loadGridArcadeEnabled, settings.saveGridArcadeEnabled),
  "monocode.diffViewer": store(settings.loadDiffViewer, settings.saveDiffViewer, oneOf("editor", "unified")),
  "monocode.formatOnSave": flag(settings.loadFormatOnSave, settings.saveFormatOnSave),
  "monocode.autosave": flag(settings.loadAutosave, settings.saveAutosave, enabled => {
    if (IS_MAC) void invoke("autosave_set_enabled", { enabled }).catch(() => {});
  }),
  "monocode.colorScheme": store(a.loadThemePreference, a.saveThemePreference, oneOf("light", "dark", "system")),
  "monocode.workspaceTheme": store(a.loadWorkspaceTheme, a.saveWorkspaceTheme, isWorkspaceThemeId),
  "monocode.accentColor": store(a.loadAccentColor, a.saveAccentColor,
    v => v === null || (typeof v === "string" && /^#[a-f0-9]{6}$/i.test(v))),
  "monocode.themeHue": number(a.loadThemeHue, a.saveThemeHue),
  "monocode.themeSaturation": number(a.loadThemeSaturation, a.saveThemeSaturation),
  "monocode.themeDarkLightness": number(a.loadThemeDarkLightness, a.saveThemeDarkLightness),
  "monocode.sidebarOpacity": number(a.loadSidebarOpacity, a.saveSidebarOpacity, a.applySidebarOpacity),
  "monocode.sidebarBlur": number(a.loadSidebarBlur, a.saveSidebarBlur, a.applySidebarBlur),
  "monocode.bodyGlass": flag(a.loadBodyGlass, a.saveBodyGlass, a.applyBodyGlass),
  "monocode.insetLayout": flag(a.loadInsetLayout, a.saveInsetLayout, a.applyInsetLayout),
  "monocode.insetGlass": flag(a.loadInsetGlass, a.saveInsetGlass),
  "monocode.transcriptLayout": store(a.loadTranscriptLayout, a.saveTranscriptLayout, oneOf("chat", "full")),
  "monocode.transcriptAnchor": flag(a.loadTranscriptAnchor, a.saveTranscriptAnchor),
  "monocode.chatBackgroundEmptyOpacity": number(a.loadChatBackgroundEmptyOpacity, a.saveChatBackgroundEmptyOpacity, a.applyChatBackgroundEmptyOpacity),
  "monocode.chatBackgroundSessionOpacity": number(a.loadChatBackgroundSessionOpacity, a.saveChatBackgroundSessionOpacity, a.applyChatBackgroundSessionOpacity),
  "monocode.chatBackgroundScope": store(a.loadChatBackgroundScope, a.saveChatBackgroundScope, oneOf("all", "empty"), a.applyChatBackgroundScope),
  "monocode.newThreadBackgroundEffect": store(a.loadNewThreadBackgroundEffect, a.setNewThreadBackgroundEffect, oneOf(...a.NEW_THREAD_BACKGROUND_EFFECTS)),
  "monocode.diffPalette": store(a.loadDiffPalette, a.saveDiffPalette, oneOf("default", "colorblind", "high-contrast"), a.applyDiffPalette),
  "monocode.showExcludedFiles": flag(a.loadShowExcludedFiles, a.saveShowExcludedFiles),
  "monocode.showRemainingUsage": flag(display.loadShowRemainingUsage, display.saveShowRemainingUsage),
  "monocode.maskEmails": flag(display.loadMaskEmails, display.saveMaskEmails),
  "monocode.composerAutocorrect": flag(display.loadComposerAutocorrect, display.saveComposerAutocorrect),
  "monocode.railMonosPinned": flag(display.loadRailMonosPinned, display.saveRailMonosPinned),
  "monocode.pacedReveal": flag(display.loadPacedReveal, display.savePacedReveal),
  "monocode.uiScale": number(loadUiScale, saveUiScale, applyUiScale),
  "monocode.sounds": flag(loadSoundsEnabled, saveSoundsEnabled),
  "monocode.features": store(readStoredOverrides, replaceFeatureOverrides, v =>
    !!v && typeof v === "object" && !Array.isArray(v) && Object.entries(v).every(
      ([key, value]) => FEATURES.some(feature => feature.id === key) && typeof value === "boolean",
    )),
};

export const settingKeys = Object.keys(stores);

export function readSettings(): Preferences {
  return Object.fromEntries(settingKeys.filter(key => localStorage.getItem(key) != null)
    .map(key => [key, stores[key].load()]));
}

export function validSettings(value: Record<string, unknown>): boolean {
  return Object.entries(value).every(([key, entry]) =>
    settingKeys.includes(key) && stores[key].valid(entry));
}

export const PREFERENCES_APPLIED = "monocode:synced-preferences";

export function applySettings(next: Preferences) {
  const current = readSettings();
  const changed = settingKeys.filter(key => JSON.stringify(current[key]) !== JSON.stringify(next[key]));
  for (const key of changed) {
    const { load, save } = stores[key];
    if (next[key] !== undefined) {
      save(next[key]);
      // Most setters intentionally tolerate a full or read-only store.
      // A sync must not acknowledge a change that didn't persist.
      if (JSON.stringify(load()) !== JSON.stringify(next[key])) {
        throw new Error("Could not save a preference");
      }
    } else {
      // A reset is represented by absence. Apply the store's own default and
      // remove the override again so the next sync doesn't resurrect it.
      localStorage.removeItem(key);
      save(load());
      localStorage.removeItem(key);
    }
  }
  if (changed.some(key => /^monocode\.(colorScheme|accentColor|theme|workspaceTheme|insetGlass)/.test(key))) {
    a.applyStoredTheme();
  }
  if (changed.length) window.dispatchEvent(new Event(PREFERENCES_APPLIED));
}

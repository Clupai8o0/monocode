// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import {
  LEARN_SETTINGS_CHANGE_EVENT, LEARN_SETTINGS_KEY, loadLearnSettings,
  saveLearnSettings, subscribeLearnSettings,
} from "./learnSettings";
import { LEARN_SETTINGS_DEFAULT } from "./types";

beforeEach(() => localStorage.clear());

it("persists both sync choices and defaults non-string values to off", () => {
  localStorage.setItem(LEARN_SETTINGS_KEY, JSON.stringify({ hub: 1, notionDatabase: [] }));
  expect(loadLearnSettings()).toMatchObject({ hub: "", notionDatabase: "" });
  saveLearnSettings({ hub: "office", notionDatabase: "abc" });
  expect(loadLearnSettings()).toMatchObject({ hub: "office", notionDatabase: "abc" });
});

it("defaults missing, malformed and invalid fields while keeping valid ones", () => {
  expect(loadLearnSettings()).toEqual(LEARN_SETTINGS_DEFAULT);
  localStorage.setItem(LEARN_SETTINGS_KEY, "{");
  expect(loadLearnSettings()).toEqual(LEARN_SETTINGS_DEFAULT);
  localStorage.setItem(LEARN_SETTINGS_KEY, JSON.stringify({
    companion: false, companionStyle: "pixel", talk: "loud", room: 0,
    newPerDay: 51, folder: {}, seasonal: "off", hemisphere: "east", extra: 5,
  }));
  expect(loadLearnSettings()).toEqual({ ...LEARN_SETTINGS_DEFAULT, companion: false, companionStyle: "pixel" });
  expect(loadLearnSettings()).toBe(loadLearnSettings());
});

it("merges and persists patches, notifies the window and unsubscribes", () => {
  const listener = vi.fn();
  const changed = vi.fn();
  window.addEventListener(LEARN_SETTINGS_CHANGE_EVENT, listener, { once: true });
  const stop = subscribeLearnSettings(changed);
  saveLearnSettings({ folder: "/packs", newPerDay: 0 });
  stop();
  saveLearnSettings({ currentPack: "demo", talk: "quiet", hemisphere: "south" });
  expect(listener).toHaveBeenCalledOnce();
  expect(changed).toHaveBeenCalledOnce();
  const saved = { ...LEARN_SETTINGS_DEFAULT, folder: "/packs", newPerDay: 0, currentPack: "demo", talk: "quiet", hemisphere: "south" };
  expect(loadLearnSettings()).toEqual(saved);
  expect(JSON.parse(localStorage.getItem(LEARN_SETTINGS_KEY)!)).toEqual(saved);
});

it("keeps edits in memory if the browser refuses a write", () => {
  vi.stubGlobal("localStorage", {
    getItem: () => null,
    setItem: () => { throw new Error("Quota exceeded"); },
  });
  try {
    saveLearnSettings({ companion: false });
    saveLearnSettings({ newPerDay: 3 });
    expect(loadLearnSettings()).toMatchObject({ companion: false, newPerDay: 3 });
  } finally {
    vi.unstubAllGlobals();
  }
});

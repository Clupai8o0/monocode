// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  CRAYON_PRESETS,
  CRAYON_VARIABLE_NAMES,
  crayonInk,
  serializeCrayonPalette,
  type CrayonPalette,
} from "./crayonTheme";

const platform = vi.hoisted(() => ({ isLinux: false, isMac: false }));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<
    typeof import("../../../platform/tauri/platform")
  >()),
  get IS_LINUX() {
    return platform.isLinux;
  },
  get IS_MAC() {
    return platform.isMac;
  },
}));

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

const root = document.documentElement;
const preset = (id: string): CrayonPalette =>
  CRAYON_PRESETS.find((entry) => entry.id === id)!.palette;
const LIGHT = preset("crayon-box");
const DARK = preset("arcade");

async function appearance() {
  return import("./appearance");
}

beforeEach(() => {
  vi.resetModules();
  invoke.mockReset();
  invoke.mockResolvedValue(true);
  platform.isLinux = false;
  platform.isMac = false;
  localStorage.clear();
  root.className = "";
  root.style.cssText = "";
});

describe("Crayon theme", () => {
  it("paints every area's fill and ink, and the page-wide colours, while on", async () => {
    const { applyCrayonTheme } = await appearance();
    applyCrayonTheme(true, DARK);

    expect(root.classList.contains("theme-crayon")).toBe(true);
    for (const name of CRAYON_VARIABLE_NAMES) {
      expect(root.style.getPropertyValue(name)).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(root.style.getPropertyValue("--crayon-rail")).toBe(DARK.rail);
    expect(root.style.getPropertyValue("--crayon-rail-ink")).toBe(
      crayonInk(DARK.rail),
    );
    expect(root.style.getPropertyValue("--color-background-base")).toBe(
      "var(--crayon-pane)",
    );
    expect(root.style.getPropertyValue("--color-content")).toBe(
      "var(--crayon-pane-ink)",
    );
    expect(root.style.getPropertyValue("--color-accent")).toBe(
      "var(--crayon-accent)",
    );
  });

  it("leaves nothing behind when turned off", async () => {
    const { applyCrayonTheme } = await appearance();
    applyCrayonTheme(true, DARK);
    applyCrayonTheme(false, DARK);

    expect(root.classList.contains("theme-crayon")).toBe(false);
    for (const name of [
      ...CRAYON_VARIABLE_NAMES,
      "--color-background-base",
      "--color-content",
      "--color-accent",
      "--user-accent-color",
    ]) {
      expect(root.style.getPropertyValue(name)).toBe("");
    }
    expect(root.classList.contains("has-user-accent")).toBe(false);
  });

  it("takes dark or light from the chat colour, not the Theme setting", async () => {
    const {
      applyCrayonTheme,
      applyThemePreference,
      resolveColorScheme,
      saveThemePreference,
      SCHEME_CHANGE_EVENT,
    } = await appearance();
    saveThemePreference("dark");
    applyThemePreference("dark");
    const schemes: string[] = [];
    window.addEventListener(SCHEME_CHANGE_EVENT, (event) =>
      schemes.push((event as CustomEvent<string>).detail),
    );

    applyCrayonTheme(true, LIGHT);
    expect(root.classList.contains("theme-light")).toBe(true);
    expect(resolveColorScheme("dark")).toBe("light");

    applyCrayonTheme(true, DARK);
    expect(root.classList.contains("theme-light")).toBe(false);

    // Same scheme again: a colour drag must not re-announce it on every tick.
    const before = schemes.length;
    applyCrayonTheme(true, { ...DARK, rail: "#123456" });
    expect(schemes.length).toBe(before);
    expect(before).toBeGreaterThan(0);

    saveThemePreference("light");
    applyCrayonTheme(false, DARK);
    expect(root.classList.contains("theme-light")).toBe(true);
    expect(resolveColorScheme("dark")).toBe("dark");
  });

  it("uses its own accent while on and gives the saved one back after", async () => {
    const { applyCrayonTheme, applyStoredTheme, saveAccentColor } =
      await appearance();
    saveAccentColor("#10b981");
    applyStoredTheme();
    expect(root.style.getPropertyValue("--user-accent-color")).toBe("#10b981");

    applyCrayonTheme(true, DARK);
    expect(root.style.getPropertyValue("--user-accent-color")).toBe(
      DARK.accent,
    );
    expect(root.classList.contains("has-user-accent")).toBe(true);

    applyCrayonTheme(false, DARK);
    expect(root.style.getPropertyValue("--user-accent-color")).toBe("#10b981");
  });

  it("stores the switch and the palette, and drops the default palette", async () => {
    const {
      loadCrayonPalette,
      loadCrayonTheme,
      saveCrayonPalette,
      saveCrayonTheme,
    } = await appearance();
    expect(loadCrayonTheme()).toBe(false);
    expect(loadCrayonPalette()).toEqual(CRAYON_PRESETS[0].palette);

    saveCrayonTheme(true);
    saveCrayonPalette(DARK);
    expect(loadCrayonTheme()).toBe(true);
    expect(loadCrayonPalette()).toEqual(DARK);

    saveCrayonPalette(CRAYON_PRESETS[0].palette);
    expect(localStorage.getItem("monocode.crayonPalette")).toBeNull();
    localStorage.setItem("monocode.crayonPalette", "{not json");
    expect(loadCrayonPalette()).toEqual(CRAYON_PRESETS[0].palette);
  });

  it("comes back from storage at launch and when another window changes it", async () => {
    const { applyStoredTheme } = await appearance();
    localStorage.setItem("monocode.crayonTheme", "1");
    localStorage.setItem(
      "monocode.crayonPalette",
      serializeCrayonPalette(DARK)!,
    );
    applyStoredTheme();
    expect(root.classList.contains("theme-crayon")).toBe(true);
    expect(root.style.getPropertyValue("--crayon-pane")).toBe(DARK.pane);

    localStorage.setItem("monocode.crayonTheme", "0");
    applyStoredTheme();
    expect(root.classList.contains("theme-crayon")).toBe(false);
  });

  it.each([false, true])(
    "keeps the macOS window opaque and filled with the chat colour (inset: %s)",
    async (inset) => {
      platform.isMac = true;
      root.classList.add("is-mac");
      root.classList.toggle("layout-inset", inset);
      localStorage.setItem("monocode.insetLayout", inset ? "1" : "0");
      const { activateWindowAppearance, applyCrayonTheme } = await appearance();
      activateWindowAppearance();
      await vi.waitFor(() =>
        expect(root.classList.contains("has-native-glass")).toBe(true),
      );

      invoke.mockClear();
      applyCrayonTheme(true, DARK);
      expect(root.classList.contains("has-native-glass")).toBe(false);
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          "set_window_glass_enabled",
          expect.objectContaining({
            enabled: false,
            background: { r: 0x17, g: 0x0b, b: 0x3b },
          }),
        ),
      );

      // A new chat colour reaches the window without a scheme change.
      invoke.mockClear();
      applyCrayonTheme(true, { ...DARK, pane: "#102030" });
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          "set_window_glass_enabled",
          expect.objectContaining({
            enabled: false,
            background: { r: 0x10, g: 0x20, b: 0x30 },
          }),
        ),
      );

      invoke.mockClear();
      applyCrayonTheme(false, DARK);
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          "set_window_glass_enabled",
          expect.objectContaining({ enabled: true }),
        ),
      );
    },
  );
});

describe("Crayon settings sync", () => {
  it("carries the switch and the palette, and refuses a palette it would not write", async () => {
    const { applySettings, readSettings, validSettings } =
      await import("../../sync/model/settings");
    const stored = serializeCrayonPalette(DARK)!;
    localStorage.setItem("monocode.crayonTheme", "1");
    localStorage.setItem("monocode.crayonPalette", stored);
    expect(readSettings()).toMatchObject({
      "monocode.crayonTheme": true,
      "monocode.crayonPalette": stored,
    });

    expect(validSettings({ "monocode.crayonPalette": stored })).toBe(true);
    expect(validSettings({ "monocode.crayonPalette": null })).toBe(true);
    for (const bad of [
      stored.toUpperCase(),
      JSON.stringify({ ...DARK, extra: "#000000" }),
      JSON.stringify({ rail: "#000000" }),
      "{not json",
      DARK,
      7,
    ]) {
      expect(validSettings({ "monocode.crayonPalette": bad })).toBe(false);
    }

    localStorage.clear();
    applySettings({
      "monocode.crayonTheme": true,
      "monocode.crayonPalette": stored,
    });
    expect(localStorage.getItem("monocode.crayonTheme")).toBe("1");
    expect(localStorage.getItem("monocode.crayonPalette")).toBe(stored);
    await vi.waitFor(() =>
      expect(root.classList.contains("theme-crayon")).toBe(true),
    );
    expect(root.style.getPropertyValue("--crayon-pane")).toBe(DARK.pane);
  });
});

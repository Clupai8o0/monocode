// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOLID_PRESETS,
  SOLID_VARIABLE_NAMES,
  solidInk,
  serializeSolidPalette,
  type SolidPalette,
} from "./solidTheme";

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
const preset = (id: string): SolidPalette =>
  SOLID_PRESETS.find((entry) => entry.id === id)!.palette;
const LIGHT = preset("paper");
const DARK = preset("ink");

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

describe("Solid theme", () => {
  it("paints every area's fill and ink, and the page-wide colours, while on", async () => {
    const { applySolidTheme } = await appearance();
    applySolidTheme(true, DARK);

    expect(root.classList.contains("theme-solid")).toBe(true);
    for (const name of SOLID_VARIABLE_NAMES) {
      expect(root.style.getPropertyValue(name)).toMatch(/^#[0-9a-f]{6}$/);
    }
    expect(root.style.getPropertyValue("--solid-rail")).toBe(DARK.rail);
    expect(root.style.getPropertyValue("--solid-rail-ink")).toBe(
      solidInk(DARK.rail),
    );
    expect(root.style.getPropertyValue("--color-background-base")).toBe(
      "var(--solid-pane)",
    );
    expect(root.style.getPropertyValue("--color-content")).toBe(
      "var(--solid-pane-ink)",
    );
    expect(root.style.getPropertyValue("--color-accent")).toBe(
      "var(--solid-accent)",
    );
  });

  it("leaves nothing behind when turned off", async () => {
    const { applySolidTheme } = await appearance();
    applySolidTheme(true, DARK);
    applySolidTheme(false, DARK);

    expect(root.classList.contains("theme-solid")).toBe(false);
    for (const name of [
      ...SOLID_VARIABLE_NAMES,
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
      applySolidTheme,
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

    applySolidTheme(true, LIGHT);
    expect(root.classList.contains("theme-light")).toBe(true);
    expect(resolveColorScheme("dark")).toBe("light");

    applySolidTheme(true, DARK);
    expect(root.classList.contains("theme-light")).toBe(false);

    // Same scheme again: a colour drag must not re-announce it on every tick.
    const before = schemes.length;
    applySolidTheme(true, { ...DARK, rail: "#123456" });
    expect(schemes.length).toBe(before);
    expect(before).toBeGreaterThan(0);

    saveThemePreference("light");
    applySolidTheme(false, DARK);
    expect(root.classList.contains("theme-light")).toBe(true);
    expect(resolveColorScheme("dark")).toBe("dark");
  });

  it("uses its own accent while on and gives the saved one back after", async () => {
    const { applySolidTheme, applyStoredTheme, saveAccentColor } =
      await appearance();
    saveAccentColor("#10b981");
    applyStoredTheme();
    expect(root.style.getPropertyValue("--user-accent-color")).toBe("#10b981");

    applySolidTheme(true, DARK);
    expect(root.style.getPropertyValue("--user-accent-color")).toBe(
      DARK.accent,
    );
    expect(root.classList.contains("has-user-accent")).toBe(true);

    applySolidTheme(false, DARK);
    expect(root.style.getPropertyValue("--user-accent-color")).toBe("#10b981");
  });

  it("stores the switch and the palette, and drops the default palette", async () => {
    const {
      loadSolidPalette,
      loadSolidTheme,
      saveSolidPalette,
      saveSolidTheme,
    } = await appearance();
    expect(loadSolidTheme()).toBe(false);
    expect(loadSolidPalette()).toEqual(SOLID_PRESETS[0].palette);

    saveSolidTheme(true);
    saveSolidPalette(DARK);
    expect(loadSolidTheme()).toBe(true);
    expect(loadSolidPalette()).toEqual(DARK);

    saveSolidPalette(SOLID_PRESETS[0].palette);
    expect(localStorage.getItem("monocode.solidPalette")).toBeNull();
    localStorage.setItem("monocode.solidPalette", "{not json");
    expect(loadSolidPalette()).toEqual(SOLID_PRESETS[0].palette);
  });

  it("comes back from storage at launch and when another window changes it", async () => {
    const { applyStoredTheme, initAppearance } = await appearance();
    localStorage.setItem("monocode.solidTheme", "1");
    localStorage.setItem("monocode.solidPalette", serializeSolidPalette(DARK)!);
    applyStoredTheme();
    expect(root.classList.contains("theme-solid")).toBe(true);
    expect(root.style.getPropertyValue("--solid-pane")).toBe(DARK.pane);

    initAppearance();
    const notify = (key: string) =>
      window.dispatchEvent(new StorageEvent("storage", { key }));

    localStorage.setItem("monocode.solidPalette", serializeSolidPalette(LIGHT)!);
    notify("monocode.someOtherKey");
    expect(root.style.getPropertyValue("--solid-pane")).toBe(DARK.pane);

    notify("monocode.solidPalette");
    expect(root.style.getPropertyValue("--solid-pane")).toBe(LIGHT.pane);

    localStorage.setItem("monocode.solidTheme", "0");
    notify("monocode.solidTheme");
    expect(root.classList.contains("theme-solid")).toBe(false);
    expect(root.style.getPropertyValue("--solid-pane")).toBe("");
  });

  it.each([false, true])(
    "keeps the macOS window opaque and filled with the chat colour (inset: %s)",
    async (inset) => {
      platform.isMac = true;
      root.classList.add("is-mac");
      root.classList.toggle("layout-inset", inset);
      localStorage.setItem("monocode.insetLayout", inset ? "1" : "0");
      const { activateWindowAppearance, applySolidTheme } = await appearance();
      activateWindowAppearance();
      await vi.waitFor(() =>
        expect(root.classList.contains("has-native-glass")).toBe(true),
      );

      invoke.mockClear();
      applySolidTheme(true, DARK);
      expect(root.classList.contains("has-native-glass")).toBe(false);
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          "set_window_glass_enabled",
          expect.objectContaining({
            enabled: false,
            background: { r: 0x17, g: 0x1b, b: 0x23 },
          }),
        ),
      );

      // A new chat colour reaches the window without a scheme change.
      invoke.mockClear();
      applySolidTheme(true, { ...DARK, pane: "#102030" });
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
      applySolidTheme(false, DARK);
      await vi.waitFor(() =>
        expect(invoke).toHaveBeenLastCalledWith(
          "set_window_glass_enabled",
          expect.objectContaining({ enabled: true }),
        ),
      );
    },
  );
});

describe("Solid settings sync", () => {
  it("carries the switch and the palette, and refuses a palette it would not write", async () => {
    const { applySettings, readSettings, validSettings } =
      await import("../../sync/model/settings");
    const stored = serializeSolidPalette(DARK)!;
    localStorage.setItem("monocode.solidTheme", "1");
    localStorage.setItem("monocode.solidPalette", stored);
    expect(readSettings()).toMatchObject({
      "monocode.solidTheme": true,
      "monocode.solidPalette": stored,
    });

    expect(validSettings({ "monocode.solidPalette": stored })).toBe(true);
    expect(validSettings({ "monocode.solidPalette": null })).toBe(true);
    for (const bad of [
      stored.toUpperCase(),
      JSON.stringify({ ...DARK, extra: "#000000" }),
      JSON.stringify({ rail: "#000000" }),
      "{not json",
      DARK,
      7,
    ]) {
      expect(validSettings({ "monocode.solidPalette": bad })).toBe(false);
    }

    localStorage.clear();
    applySettings({
      "monocode.solidTheme": true,
      "monocode.solidPalette": stored,
    });
    expect(localStorage.getItem("monocode.solidTheme")).toBe("1");
    expect(localStorage.getItem("monocode.solidPalette")).toBe(stored);
    await vi.waitFor(() =>
      expect(root.classList.contains("theme-solid")).toBe(true),
    );
    expect(root.style.getPropertyValue("--solid-pane")).toBe(DARK.pane);
  });
});

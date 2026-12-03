import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  FEATURES,
  clearFeatureSwitchTestOverride,
  forceAllFeaturesOn,
  isFeatureOn,
  resetFeature,
  setFeatureOn,
  subscribeFeatures,
} from "./featureSwitches";

describe("featureSwitches", () => {
  const storage = new Map<string, string>();

  beforeEach(() => {
    storage.clear();
    forceAllFeaturesOn(true);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => {
        storage.set(key, value);
      },
      removeItem: (key: string) => {
        storage.delete(key);
      },
    });
  });

  afterEach(() => {
    forceAllFeaturesOn(true);
    vi.unstubAllGlobals();
  });

  it("uses catalog defaults when nothing is stored", () => {
    clearFeatureSwitchTestOverride();
    expect(isFeatureOn("provider.devin")).toBe(false);
    expect(isFeatureOn("inbox")).toBe(true);
    expect(isFeatureOn("automations")).toBe(true);
  });

  it("persists overrides and resets to default", () => {
    clearFeatureSwitchTestOverride();
    setFeatureOn("inbox", false);
    expect(isFeatureOn("inbox")).toBe(false);
    expect(storage.get("monocode.features")).toContain("inbox");
    resetFeature("inbox");
    expect(isFeatureOn("inbox")).toBe(true);
  });

  it("ignores unknown ids and warns on corrupt JSON", () => {
    clearFeatureSwitchTestOverride();
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    storage.set("monocode.features", "{not-json");
    expect(isFeatureOn("inbox")).toBe(true);
    storage.set("monocode.features", '{"bogus":true,"inbox":1}');
    expect(isFeatureOn("inbox")).toBe(true);
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it("notifies subscribers and supports force-all-on for tests", () => {
    forceAllFeaturesOn(false);
    const seen: boolean[] = [];
    const stop = subscribeFeatures(() => {
      seen.push(isFeatureOn("notes"));
    });
    setFeatureOn("notes", false);
    forceAllFeaturesOn(true);
    expect(seen.length).toBeGreaterThanOrEqual(2);
    stop();
  });

  it("lists every feature with a unique id", () => {
    const ids = FEATURES.map((feature) => feature.id);
    expect(new Set(ids).size).toBe(ids.length);
  });
});

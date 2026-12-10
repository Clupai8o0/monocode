// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CATALOG_MAX_AGE_MS,
  catalogFresh,
  clearCatalogCache,
  loadCachedCatalogs,
  markCatalogStale,
  saveCatalog,
} from "./catalogCache";
import {
  hasLiveCatalog,
  hydrateCachedCatalogs,
  modelsFor,
  resetHarnessModelOverlays,
  setHarnessModels,
  type AgentModel,
} from "./models";

const model: AgentModel = {
  id: "grok:live",
  harness: "grok",
  name: "Live",
  nativeId: "live",
};
beforeEach(() => {
  localStorage.clear();
  resetHarnessModelOverlays();
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("catalog persistence", () => {
  it("saves per harness and caps each catalog at 600 entries", () => {
    saveCatalog(
      "grok",
      Array.from({ length: 650 }, (_, i) => ({ ...model, id: `grok:${i}` })),
      100,
    );
    saveCatalog(
      "opencode",
      [{ ...model, harness: "opencode", id: "opencode:live" }],
      200,
    );
    expect(loadCachedCatalogs().grok?.models).toHaveLength(600);
    // A cut-down list is stale, so the next start reloads the full one.
    expect(loadCachedCatalogs().grok?.at).toBe(0);
    expect(loadCachedCatalogs().opencode?.at).toBe(200);
  });

  it.each([
    "garbage",
    "null",
    "[]",
    '{"grok":null}',
    '{"grok":{"at":1,"models":[null,{}]}}',
  ])("tolerates corrupt storage: %s", (raw) => {
    localStorage.setItem("monocode.modelCatalog.v1", raw);
    expect(loadCachedCatalogs()).toEqual({});
  });

  it("expires after 24 hours and can explicitly become stale", () => {
    const now = 1_800_000_000_000;
    saveCatalog("grok", [model], now);
    expect(catalogFresh("grok", now + CATALOG_MAX_AGE_MS - 1)).toBe(true);
    expect(catalogFresh("grok", now + CATALOG_MAX_AGE_MS)).toBe(false);
    expect(catalogFresh("opencode", now)).toBe(false);
    markCatalogStale("grok");
    expect(loadCachedCatalogs().grok).toEqual({ at: 0, models: [model] });
    expect(catalogFresh("grok", now)).toBe(false);
  });

  it("persists live models and hydrates overlays without refreshing timestamps", () => {
    setHarnessModels("grok", [model]);
    expect(loadCachedCatalogs().grok?.models).toEqual([model]);
    saveCatalog("grok", [model], 123);
    resetHarnessModelOverlays();
    expect(hasLiveCatalog("grok")).toBe(false);
    hydrateCachedCatalogs();
    expect(modelsFor("grok")).toEqual([model]);
    expect(loadCachedCatalogs().grok?.at).toBe(123);
    clearCatalogCache();
    expect(loadCachedCatalogs()).toEqual({});
  });

  it("hydrates once when the models module loads", async () => {
    saveCatalog("grok", [model], 123);
    vi.resetModules();
    const reloaded = await import("./models");
    expect(reloaded.modelsFor("grok")).toEqual([model]);
    expect(loadCachedCatalogs().grok?.at).toBe(123);
  });

  it("is safe when localStorage is unavailable or refuses writes", () => {
    vi.stubGlobal("localStorage", undefined);
    expect(loadCachedCatalogs()).toEqual({});
    expect(() => saveCatalog("grok", [model])).not.toThrow();
    expect(() => hydrateCachedCatalogs()).not.toThrow();
    vi.stubGlobal("localStorage", {
      getItem() {
        throw new Error("blocked");
      },
      setItem() {
        throw new Error("blocked");
      },
    });
    expect(loadCachedCatalogs()).toEqual({});
    expect(() => saveCatalog("grok", [model])).not.toThrow();
  });
});

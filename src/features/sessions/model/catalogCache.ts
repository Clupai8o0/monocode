import type { AgentModel } from "./models";
import type { HarnessId } from "./session";

const STORAGE_KEY = "monocode.modelCatalog.v1";
export const MAX_MODELS = 600;
export const CATALOG_MAX_AGE_MS = 24 * 3600_000;
type CachedCatalogs = Partial<
  Record<HarnessId, { at: number; models: AgentModel[] }>
>;

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

// Avoid runtime imports from session/models: their initialization is circular.
const harnesses: readonly HarnessId[] = [
  "claude",
  "codex",
  "cursor",
  "grok",
  "opencode",
  "pi",
  "omp",
  "fx",
  "hermes",
  "antigravity",
  "devin",
];

export function loadCachedCatalogs(): CachedCatalogs {
  try {
    if (typeof localStorage === "undefined") return {};
    const data = record(JSON.parse(localStorage.getItem(STORAGE_KEY) ?? "{}"));
    const catalogs: CachedCatalogs = {};
    for (const harness of harnesses) {
      const entry = record(data?.[harness]);
      if (!Array.isArray(entry?.models)) continue;
      const models = entry.models
        .filter((value): value is AgentModel => {
          const model = record(value);
          return (
            model?.harness === harness &&
            typeof model.id === "string" &&
            typeof model.name === "string"
          );
        })
        .slice(0, MAX_MODELS);
      if (!models.length) continue;
      catalogs[harness] = {
        at:
          typeof entry.at === "number" && Number.isFinite(entry.at)
            ? entry.at
            : 0,
        models,
      };
    }
    return catalogs;
  } catch {
    return {};
  }
}

function writeCatalogs(catalogs: CachedCatalogs): void {
  try {
    if (typeof localStorage !== "undefined")
      localStorage.setItem(STORAGE_KEY, JSON.stringify(catalogs));
  } catch {
    // Persistence is optional when storage is blocked or full.
  }
}

export function saveCatalog(
  harness: HarnessId,
  models: AgentModel[],
  now = Date.now(),
): void {
  writeCatalogs({
    ...loadCachedCatalogs(),
    // A cut-down list is kept for the menu but marked stale, so the next
    // start reloads the full one.
    [harness]: { at: models.length > MAX_MODELS ? 0 : now, models: models.slice(0, MAX_MODELS) },
  });
}

export function catalogFresh(harness: HarnessId, now = Date.now()): boolean {
  const entry = loadCachedCatalogs()[harness];
  return (
    !!entry &&
    entry.at > 0 &&
    now >= entry.at &&
    now - entry.at < CATALOG_MAX_AGE_MS
  );
}

export function markCatalogStale(harness: HarnessId): void {
  const catalogs = loadCachedCatalogs();
  const entry = catalogs[harness];
  if (entry) writeCatalogs({ ...catalogs, [harness]: { ...entry, at: 0 } });
}

/** Test seam: resetting overlays alone deliberately keeps persisted catalogs. */
export function clearCatalogCache(): void {
  try {
    if (typeof localStorage !== "undefined")
      localStorage.removeItem(STORAGE_KEY);
  } catch {
    // Storage may be unavailable in Node or a restricted webview.
  }
}

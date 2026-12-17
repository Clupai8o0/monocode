import {
  isLiveHarness,
  refreshHarnessCatalogs,
} from "../../../integrations/harness/core/registry";
import type { HarnessId } from "./session";

// Share the throttle with the picker so a focus followed by an open only
// spawns the harness CLI once.
export const PICKER_CATALOG_TTL_MS = 5 * 60_000;
const lastRefresh = new Map<HarnessId, number>();

/** Mark the catalogs due for a forced re-read and leave the rest to the cache. */
export function takeStaleCatalogs(
  harnesses: HarnessId[],
  now: number = Date.now(),
): { stale: HarnessId[]; fresh: HarnessId[] } {
  const stale: HarnessId[] = [];
  const fresh: HarnessId[] = [];
  for (const harness of new Set(harnesses)) {
    const last = lastRefresh.get(harness);
    if (last === undefined || now - last >= PICKER_CATALOG_TTL_MS) {
      lastRefresh.set(harness, now);
      stale.push(harness);
    } else {
      fresh.push(harness);
    }
  }
  return { stale, fresh };
}

/** Test seam. */
export function resetPickerCatalogRefreshes() {
  lastRefresh.clear();
}

export function startCatalogAutoRefresh(opts: {
  harnesses: () => HarnessId[];
  refresh?: (ids: HarnessId[]) => void;
  intervalMs?: number;
  target?: Pick<Window, "addEventListener" | "removeEventListener">;
  doc?: Pick<
    Document,
    "addEventListener" | "removeEventListener" | "visibilityState"
  >;
}): () => void {
  const {
    harnesses,
    refresh = (ids) => void refreshHarnessCatalogs(ids, { force: true }),
    intervalMs = 30 * 60_000,
    target = window,
    doc = document,
  } = opts;

  function refreshStale() {
    const { stale } = takeStaleCatalogs(harnesses().filter(isLiveHarness));
    if (stale.length > 0) {
      refresh(stale);
    }
  }

  function refreshIfVisible() {
    if (doc.visibilityState === "visible") {
      refreshStale();
    }
  }

  // Show cached models at launch while the CLI checks for new ones.
  refreshStale();
  target.addEventListener("focus", refreshStale);
  doc.addEventListener("visibilitychange", refreshIfVisible);
  const timer = setInterval(refreshIfVisible, intervalMs);
  return () => {
    target.removeEventListener("focus", refreshStale);
    doc.removeEventListener("visibilitychange", refreshIfVisible);
    clearInterval(timer);
  };
}

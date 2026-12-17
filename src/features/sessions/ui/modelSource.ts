import { createContext, useContext } from "react";
import {
  findModel,
  modelsFor,
  resolveModel,
  type AgentModel,
} from "../model/models";
import type { HarnessId } from "../model/session";
import {
  hasProbedHarnessAvailability,
  isHarnessAvailable,
  probeHarnessAvailability,
} from "../../../integrations/harness/core/availability";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";

/** Where the model picker gets its models and provider availability. The
 * default is this computer's catalog; a remote session supplies its host's. */
export type ModelSource = {
  /** Present only for non-local sources; local sources use global stores. */
  id?: string;
  modelsFor(harness: HarnessId): AgentModel[];
  resolve(harness: HarnessId, id?: string): AgentModel;
  find(id: string): AgentModel | undefined;
  available(harness: HarnessId): boolean;
  probed(): boolean;
  /** Refresh availability and catalogs, when the source supports it. */
  refresh(harnesses: HarnessId[]): void;
};

/** How long a picker-opened catalog stays fresh before the next open re-reads
 * it. Without this a live catalog loaded at launch is kept until restart, so
 * a model the account gains later (e.g. a new Codex release) never shows. */
export const PICKER_CATALOG_TTL_MS = 5 * 60_000;

const lastPickerRefresh = new Map<HarnessId, number>();

/** Splits harnesses into those whose picker catalog is due a forced re-read
 * and those a routine refresh covers; marks the due ones as refreshed now. */
export function takeStaleCatalogs(
  harnesses: HarnessId[],
  now: number = Date.now(),
): { stale: HarnessId[]; fresh: HarnessId[] } {
  const stale: HarnessId[] = [];
  const fresh: HarnessId[] = [];
  for (const harness of new Set(harnesses)) {
    const last = lastPickerRefresh.get(harness);
    if (last === undefined || now - last >= PICKER_CATALOG_TTL_MS) {
      lastPickerRefresh.set(harness, now);
      stale.push(harness);
    } else {
      fresh.push(harness);
    }
  }
  return { stale, fresh };
}

/** Test seam. */
export function resetPickerCatalogRefreshes() {
  lastPickerRefresh.clear();
}

export const LOCAL_MODEL_SOURCE: ModelSource = {
  modelsFor,
  resolve: resolveModel,
  find: findModel,
  available: isHarnessAvailable,
  probed: hasProbedHarnessAvailability,
  refresh: (harnesses) => {
    void probeHarnessAvailability();
    const { stale, fresh } = takeStaleCatalogs(harnesses);
    if (stale.length > 0) {
      void refreshHarnessCatalogs(stale, { force: true });
    }
    if (fresh.length > 0) {
      void refreshHarnessCatalogs(fresh);
    }
  },
};

export const ModelSourceContext =
  createContext<ModelSource>(LOCAL_MODEL_SOURCE);

export const useModelSource = () => useContext(ModelSourceContext);

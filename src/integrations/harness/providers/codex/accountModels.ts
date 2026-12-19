import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import { modelEffortSetting } from "../../../../features/sessions/model/models";
import type { JsonRpcClient } from "../../core/jsonRpc";
import type { HarnessEvent } from "../../core/types";
import {
  listCodexModelRows,
  parseCodexModel,
  withCodexCatalogTimeout,
  type ListModels,
} from "./codexCatalog";
import { asRecord } from "./codexProtocol";

export type AccountModel = {
  model: string;
  displayName: string;
  isDefault: boolean;
  hidden: boolean;
  efforts: string[];
  defaultEffort?: string;
};

export type ModelFallback = {
  model: string;
  /** Only set when the requested effort needs to change. */
  effort?: string;
  notice: string;
};

const CACHE_MS = 5 * 60_000;
const LIST_TIMEOUT_MS = 5_000;
const cache = new Map<string, { at: number; models: AccountModel[] }>();

export function parseAccountModels(rows: unknown[]): AccountModel[] {
  return rows.flatMap((raw) => {
    const row = asRecord(raw);
    const model = parseCodexModel(row, true);
    if (!row || !model?.nativeId) return [];
    const reasoning = modelEffortSetting(model);
    return [
      {
        model: model.nativeId,
        displayName: model.name,
        isDefault: row.isDefault === true,
        hidden: row.hidden === true,
        efforts: reasoning?.options.map((option) => option.value) ?? [],
        defaultEffort: reasoning?.value,
      },
    ];
  });
}

export function accountModelFallback(
  requested: string | undefined,
  effort: string | undefined,
  models: readonly AccountModel[] | null | undefined,
): ModelFallback | null {
  if (!requested || !models?.length) return null;
  if (models.some((entry) => entry.model === requested)) return null;
  const visible = models.filter((entry) => !entry.hidden);
  const pick =
    visible.find((entry) => entry.isDefault) ??
    models.find((entry) => entry.isDefault) ??
    visible[0];
  if (!pick) return null;
  const changeEffort =
    effort && pick.efforts.length > 0 && !pick.efforts.includes(effort);
  const defaultEffort =
    pick.defaultEffort && pick.efforts.includes(pick.defaultEffort)
      ? pick.defaultEffort
      : pick.efforts[0];
  return {
    model: pick.model,
    ...(changeEffort ? { effort: defaultEffort } : {}),
    notice: `${requested} isn't available on this Codex account's plan, so this chat uses ${pick.displayName}.`,
  };
}

/** Only a complete, nonempty list can establish that a model is missing. */
export async function loadAccountModels(
  accountId: string,
  list: ListModels,
  timeoutMs = LIST_TIMEOUT_MS,
): Promise<AccountModel[] | null> {
  const hit = cache.get(accountId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.models;
  let expired = false;
  let pages = 0;
  try {
    const rows = await withCodexCatalogTimeout(
      timeoutMs,
      () =>
        listCodexModelRows((params) => {
          pages += 1;
          if (expired || pages > 10)
            throw new Error("Incomplete Codex model list");
          return list({ ...params, includeHidden: true });
        }),
      () => {
        expired = true;
      },
    );
    const models = parseAccountModels(rows);
    if (!models.length) return null;
    cache.set(accountId, { at: Date.now(), models });
    return models;
  } catch {
    return null;
  }
}

/** The picker uses the default login. Check other plans on their own child. */
export async function checkAccountModel(
  rpc: JsonRpcClient,
  accountId: string | undefined,
  model: string,
  effort?: string,
): Promise<ModelFallback | null> {
  if (!model || !accountId || sameProviderAccountId(accountId, undefined))
    return null;
  const models = await loadAccountModels(accountId, (params) =>
    rpc.request("model/list", params, LIST_TIMEOUT_MS),
  );
  return accountModelFallback(model, effort, models);
}

export function reportModelFallback(
  fallback: ModelFallback,
  onEvent: (event: HarnessEvent) => void,
): void {
  onEvent({
    type: "session.configChanged",
    model: `codex:${fallback.model}`,
    runningTurnModel: `codex:${fallback.model}`,
    ...(fallback.effort
      ? { modelSettings: { reasoningEffort: fallback.effort } }
      : {}),
  });
  onEvent({ type: "status", text: fallback.notice });
}

/**
 * The fallback's effort replaces the one the turn was sent with. An effort
 * picked while the model list loaded is newer, so it stays.
 */
export function withoutStaleEffort<E extends HarnessEvent>(
  event: E,
  sent: Record<string, string> | undefined,
  now: Record<string, string> | undefined,
): E {
  if (event.type !== "session.configChanged" || !event.modelSettings)
    return event;
  if (sent?.reasoningEffort === now?.reasoningEffort) return event;
  const { reasoningEffort: _stale, ...modelSettings } = event.modelSettings;
  return { ...event, modelSettings };
}

export function clearAccountModelCache(): void {
  cache.clear();
}

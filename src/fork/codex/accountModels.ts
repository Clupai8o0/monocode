// Fork: Codex logins on different ChatGPT plans offer different models. The
// model picker lists the default login's catalog, so a session on another
// login can ask for a model its plan refuses ("The 'gpt-6.2-sol' model is not
// supported when using Codex with a ChatGPT account."). Each session checks
// its pick against its own login's model/list and falls back to that login's
// default model instead of failing the turn.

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
  /** Set when the session's reasoning effort is not offered by `model`. */
  effort?: string;
  notice: string;
};

type ListModels = (params: Record<string, unknown>) => Promise<{
  data?: unknown[];
  nextCursor?: string | null;
}>;

const CACHE_MS = 5 * 60_000;
const cache = new Map<string, { at: number; models: AccountModel[] }>();

export function parseAccountModels(rows: unknown[]): AccountModel[] {
  const models: AccountModel[] = [];
  for (const raw of rows) {
    if (!raw || typeof raw !== "object") continue;
    const rec = raw as Record<string, unknown>;
    const model =
      str(rec.model) ?? str(rec.slug) ?? str(rec.id);
    if (!model) continue;
    const efforts = Array.isArray(rec.supportedReasoningEfforts)
      ? rec.supportedReasoningEfforts.flatMap((entry) => {
          if (typeof entry === "string") return [entry];
          if (!entry || typeof entry !== "object") return [];
          const row = entry as Record<string, unknown>;
          const value = str(row.reasoningEffort) ?? str(row.id);
          return value ? [value] : [];
        })
      : [];
    models.push({
      model,
      displayName: str(rec.displayName) ?? model,
      isDefault: rec.isDefault === true,
      hidden: rec.hidden === true,
      efforts,
      defaultEffort: str(rec.defaultReasoningEffort),
    });
  }
  return models;
}

/**
 * The model to run instead of `requested`, or null when `requested` is fine
 * (or the account's list is unknown, so there is nothing to check against).
 */
export function accountModelFallback(
  requested: string | undefined,
  effort: string | undefined,
  models: readonly AccountModel[] | null | undefined,
): ModelFallback | null {
  if (!requested || !models || models.length === 0) return null;
  if (models.some((entry) => entry.model === requested)) return null;
  const visible = models.filter((entry) => !entry.hidden);
  const pick =
    visible.find((entry) => entry.isDefault) ??
    models.find((entry) => entry.isDefault) ??
    visible[0];
  if (!pick) return null;
  const keepEffort =
    !effort || pick.efforts.length === 0 || pick.efforts.includes(effort);
  const nextEffort = keepEffort
    ? undefined
    : (pick.defaultEffort ?? pick.efforts[0]);
  return {
    model: pick.model,
    ...(nextEffort ? { effort: nextEffort } : {}),
    notice: `${requested} isn't available on this Codex account's plan, so this chat uses ${pick.displayName}.`,
  };
}

/** The account's models, cached per account for a few minutes; null on error. */
export async function loadAccountModels(
  accountId: string,
  list: ListModels,
  timeoutMs = 5_000,
): Promise<AccountModel[] | null> {
  const hit = cache.get(accountId);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.models;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows: unknown[] = [];
    const work = (async () => {
      let cursor: string | null | undefined;
      let pages = 0;
      do {
        const page = await list({
          includeHidden: true,
          ...(cursor ? { cursor } : {}),
        });
        if (Array.isArray(page.data)) rows.push(...page.data);
        cursor = page.nextCursor ?? null;
        pages += 1;
      } while (cursor && pages < 10);
    })();
    work.catch(() => undefined);
    await Promise.race([
      work,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("timeout")), timeoutMs);
      }),
    ]);
    const models = parseAccountModels(rows);
    if (models.length === 0) return null;
    cache.set(accountId, { at: Date.now(), models });
    return models;
  } catch {
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function clearAccountModelCache(): void {
  cache.clear();
}

function str(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

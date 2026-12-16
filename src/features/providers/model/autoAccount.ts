/**
 * Slot 6: Auto account for new chats. On by default per provider; a new chat
 * with no pinned account takes `pickAccount`'s choice from the cached plans
 * and usage, so picking never waits on the network.
 */
import { useSyncExternalStore } from "react";
import {
  pickAccount,
  type AccountPick,
  type AccountRole,
  type PickCandidate,
} from "./accountPick";
import { accountHeadroom } from "./accountUsage";
import {
  readProviderAccountIdentity,
  type ProviderAccountIdentity,
} from "./providerAccountIdentity";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  providerAccounts,
  selectedProviderAccountId,
  supportsAccountProfiles,
  supportsProviderAccounts,
  type ProviderAccountProvider,
} from "./providerAccounts";
import { getCachedRateLimits, loadRateLimits } from "./rateLimitsCache";
import { exhaustedWindowResetAt, providerSignedOut } from "./rateLimits";
import { getCursorUsage } from "./cursorUsage";
import { harnessUsageQuotaUntil } from "./harnessUsage";
import { inPanopticFolder as panopticFolder } from "./harnessQuotaSnapshot";

const AUTO_KEY = "monocode.accounts.auto.v1";
/** Smoke runs seed fake plans and usage: {"claude:default": {"plan": "Ultra", "headroom": 50}}. */
export const SMOKE_ACCOUNTS_KEY = "monocode.smoke.accounts";

const listeners = new Set<() => void>();
const identities = new Map<string, ProviderAccountIdentity | null>();

function readAuto(): Partial<Record<ProviderAccountProvider, boolean>> {
  try {
    const raw = localStorage.getItem(AUTO_KEY);
    const value: unknown = raw ? JSON.parse(raw) : {};
    return value && typeof value === "object" ? value : {};
  } catch {
    return {};
  }
}

export function autoAccountEnabled(provider: ProviderAccountProvider): boolean {
  return readAuto()[provider] !== false;
}

export function setAutoAccount(
  provider: ProviderAccountProvider,
  enabled: boolean,
): void {
  localStorage.setItem(
    AUTO_KEY,
    JSON.stringify({ ...readAuto(), [provider]: enabled }),
  );
  for (const listener of listeners) listener();
}

export function useAutoAccount(provider: ProviderAccountProvider): boolean {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => autoAccountEnabled(provider),
  );
}

type SmokeAccount = {
  plan?: string;
  email?: string;
  headroom?: number | null;
  /** Slot 8b: when an exhausted smoke account comes back (unix ms, or "+30m"). */
  resetsAt?: number | string;
};

function smokeAccounts(): Record<string, SmokeAccount> | null {
  try {
    const raw = localStorage.getItem(SMOKE_ACCOUNTS_KEY);
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    return value && typeof value === "object"
      ? (value as Record<string, SmokeAccount>)
      : null;
  } catch {
    return null;
  }
}

/** Plan text for an account, from the smoke seed or the identity cache. */
export function cachedAccountPlan(
  provider: ProviderAccountProvider,
  accountId: string,
): string | null {
  const key = `${provider}:${accountId}`;
  const smoke = smokeAccounts();
  if (smoke) return smoke[key]?.plan ?? null;
  return identities.get(key)?.plan ?? null;
}

/** Email for an account, from the smoke seed or the identity cache. */
export function cachedAccountEmail(
  provider: ProviderAccountProvider,
  accountId: string,
): string | null {
  const key = `${provider}:${accountId}`;
  const smoke = smokeAccounts();
  if (smoke) return smoke[key]?.email ?? null;
  return identities.get(key)?.email ?? null;
}

/**
 * Slot 6b: the client's Codex seat ("codex-3", or a meter-only "meter-..."
 * account) is for Panoptic only: outside a Panoptic folder Auto never picks
 * it and an explicit pick is refused. Inside one it is used first.
 */
export function meterOnlyAccount(
  provider: ProviderAccountProvider,
  account: { id: string; label: string },
): boolean {
  if (provider !== "codex") return false;
  const norm = (text: string) => text.toLowerCase().replace(/[\s_]+/g, "-");
  return (
    account.id.startsWith("meter-") ||
    /^codex-?3$/.test(norm(account.id)) ||
    /^codex-?3$/.test(norm(account.label))
  );
}

export { panopticFolder };

/** Check the effective login, including a pinned account or a project default. */
export function accountStartError(
  provider: ProviderAccountProvider,
  id: string,
  cwd?: string,
): string | undefined {
  const account = providerAccounts(provider).find((entry) => entry.id === id);
  if (!account) {
    return "This conversation uses a removed provider account. Switch accounts from the usage control to start a new conversation.";
  }
  if (meterOnlyAccount(provider, account) && !panopticFolder(cwd)) {
    return `${account.label} is only for Panoptic projects; pick another ${provider} account`;
  }
}

/** Every account of `provider` as the picker sees it, from caches only. */
export function accountCandidates(
  provider: ProviderAccountProvider,
  now = Date.now(),
  cwd?: string,
): PickCandidate[] {
  const smoke = smokeAccounts();
  return providerAccounts(provider).map((account) => {
    const key = `${provider}:${account.id}`;
    const limits = smoke ? undefined : getCachedRateLimits(provider, account.id);
    const headroom = smoke
      ? (smoke[key]?.headroom ?? null)
      : accountHeadroom(limits, now);
    const blocked =
      (limits && providerSignedOut(limits)) ||
      (meterOnlyAccount(provider, account) && !panopticFolder(cwd));
    return {
      id: account.id,
      label: account.label,
      plan: cachedAccountPlan(provider, account.id),
      headroom,
      ...(blocked ? { blocked: true } : {}),
    };
  });
}

/**
 * Auto's choice for a new chat, or null when Auto is off, the provider keeps a
 * single login, or nothing can be picked (the caller keeps its own default).
 * A handoff away from a limited account passes `exclude` and picks even with
 * Auto off: the user asked to move the work.
 */
export function autoAccountPick(
  provider: ProviderAccountProvider,
  role: AccountRole,
  exclude: string[] = [],
  cwd?: string,
): AccountPick | null {
  if (!supportsAccountProfiles(provider)) return null;
  if (!autoAccountEnabled(provider) && exclude.length === 0) return null;
  const candidates = accountCandidates(provider, Date.now(), cwd);
  if (candidates.length < 2) return null;
  return pickAccount({ provider, candidates, role, exclude });
}

export type ResolvedAccount = {
  id: string;
  label: string;
  pick?: { chip: string; reason: string };
};

/**
 * Resolve an account choice for `sessions.start`.
 *
 * - Omitted: uses `autoAccountPick(provider, role)` (returns null when Auto is
 *   off or the provider has only one login, so callers keep the project default).
 * - `"auto"`: picks by plan and headroom even if the Auto toggle is off.
 * - `"other"`: picks another configured account, excluding `sourceAccountId`.
 * - Anything else: matches exact ID, unique case-insensitive label or cached
 *   email, `"main"` -> default, or `"cx"` -> the sole non-default Claude profile.
 */
export function resolveRequestedAccount(input: {
  provider: ProviderAccountProvider;
  requested?: string;
  role: AccountRole;
  sourceAccountId?: string;
  /** The new session's project; a meter-only account works only in Panoptic. */
  cwd?: string;
}): ResolvedAccount | null {
  const { provider, requested, role, sourceAccountId, cwd } = input;
  const resolved = resolveAccountChoice(
    provider,
    requested,
    role,
    sourceAccountId,
    cwd,
  );
  const id = resolved?.id ?? selectedProviderAccountId(provider, cwd);
  const error = accountStartError(provider, id, cwd);
  if (error) throw new Error(error);
  return resolved;
}

function resolveAccountChoice(
  provider: ProviderAccountProvider,
  requested: string | undefined,
  role: AccountRole,
  sourceAccountId: string | undefined,
  cwd: string | undefined,
): ResolvedAccount | null {
  const accounts = providerAccounts(provider);
  const labelOf = (id: string) =>
    accounts.find((entry) => entry.id === id)?.label ?? "Default account";

  if (requested === undefined) {
    const pick = autoAccountPick(provider, role, [], cwd);
    if (!pick) return null;
    return {
      id: pick.id,
      label: labelOf(pick.id),
      pick: { chip: pick.chip, reason: pick.reason },
    };
  }

  const needle = requested.trim();
  const lower = needle.toLowerCase();
  const candidates = accountCandidates(provider, Date.now(), cwd);

  if (lower === "auto") {
    if (supportsAccountProfiles(provider) && candidates.length >= 2) {
      const pick = pickAccount({ provider, candidates, role });
      if (pick) {
        return {
          id: pick.id,
          label: labelOf(pick.id),
          pick: { chip: pick.chip, reason: pick.reason },
        };
      }
    }
    return {
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      label: labelOf(DEFAULT_PROVIDER_ACCOUNT_ID),
    };
  }

  if (lower === "other") {
    const exclude = [sourceAccountId ?? DEFAULT_PROVIDER_ACCOUNT_ID];
    const pick = supportsAccountProfiles(provider)
      ? pickAccount({ provider, candidates, role, exclude })
      : null;
    if (!pick) {
      throw new Error(
        `No other ${provider} account is configured; add one in Settings > Accounts or run models.list`,
      );
    }
    return {
      id: pick.id,
      label: labelOf(pick.id),
      pick: { chip: pick.chip, reason: pick.reason },
    };
  }

  const byId = accounts.find((entry) => entry.id === needle);
  if (byId) return { id: byId.id, label: byId.label };

  const byLabel = accounts.filter(
    (entry) => entry.label.toLowerCase() === lower,
  );
  if (byLabel.length === 1) {
    return { id: byLabel[0].id, label: byLabel[0].label };
  }
  if (byLabel.length > 1) {
    throw new Error(
      `Multiple ${provider} accounts share label "${needle}"; pass the exact account ID from models.list`,
    );
  }

  const byEmail = accounts.filter(
    (entry) => cachedAccountEmail(provider, entry.id)?.toLowerCase() === lower,
  );
  if (byEmail.length === 1) {
    return { id: byEmail[0].id, label: byEmail[0].label };
  }
  if (byEmail.length > 1) {
    throw new Error(
      `Multiple ${provider} accounts share email "${needle}"; pass the exact account ID from models.list`,
    );
  }

  if (lower === "main") {
    return {
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      label: labelOf(DEFAULT_PROVIDER_ACCOUNT_ID),
    };
  }

  if (lower === "cx" && provider === "claude") {
    const extra = accounts.filter(
      (entry) => entry.id !== DEFAULT_PROVIDER_ACCOUNT_ID,
    );
    if (extra.length === 1) {
      return { id: extra[0].id, label: extra[0].label };
    }
    if (extra.length === 0) {
      throw new Error(
        "No second Claude account is configured; add cx in Settings > Accounts",
      );
    }
    throw new Error(
      "Multiple non-default Claude accounts exist; pass the exact account ID from models.list",
    );
  }

  const available = accounts
    .map((entry) => `${entry.id} (${entry.label})`)
    .join(", ");
  throw new Error(
    `Unknown ${provider} account "${needle}". Available: ${available}; run models.list`,
  );
}

/**
 * Fill the plan cache and usage for every account, so the next pick is
 * instant. `force` refetches usage (the periodic refresh), so an account
 * spent elsewhere stops looking free.
 */
export async function primeAccountCandidates(
  providers: ProviderAccountProvider[] = ["claude", "codex"],
  force = false,
): Promise<void> {
  if (smokeAccounts()) return;
  await Promise.all(
    providers.flatMap((provider) =>
      providerAccounts(provider).map(async (account) => {
        const key = `${provider}:${account.id}`;
        const [identity] = await Promise.all([
          readProviderAccountIdentity(provider, account.id),
          loadRateLimits(provider, account.id, force).catch(() => undefined),
        ]);
        identities.set(key, identity);
      }),
    ),
  );
}

function smokeResetAt(value: SmokeAccount["resetsAt"], now: number): number | null {
  if (typeof value === "number") return value;
  const relative = typeof value === "string" ? /^\+(\d+)m$/.exec(value) : null;
  return relative ? now + Number(relative[1]) * 60_000 : null;
}

/**
 * Slot 8b: when every account of `harness` is out of quota, the time the
 * first one comes back (null when unknown); undefined while any account has
 * headroom or there is no usage data. From caches only, never the network.
 */
export function harnessQuotaUntil(
  harness: string,
  now = Date.now(),
  cwd?: string,
  model?: string,
): number | null | undefined {
  if (!supportsProviderAccounts(harness as never)) {
    if (harness === "cursor") {
      const usage = getCursorUsage();
      if (usage.status !== "ok") return undefined;
      const auto = usage.bars.find((bar) => bar.label === "Auto");
      if (!auto || auto.usedPercent < 100) return undefined;
      // A cycle whose reset already passed is back, though the cache is old.
      if (auto.resetsAt != null && auto.resetsAt <= now) return undefined;
      return auto.resetsAt;
    }
    const nativeModel = model?.startsWith(`${harness}:`) ? model.slice(harness.length + 1) : model;
    return harnessUsageQuotaUntil(harness, now, nativeModel);
  }
  const provider = harness as ProviderAccountProvider;
  const smoke = smokeAccounts();
  const usable = accountCandidates(provider, now, cwd).filter((c) => !c.blocked);
  // All logins are blocked. No reset time is known.
  if (!usable.length) return null;
  let until: number | null = null;
  for (const candidate of usable) {
    if (candidate.headroom == null || candidate.headroom > 0) return undefined;
    const reset = smoke
      ? smokeResetAt(smoke[`${provider}:${candidate.id}`]?.resetsAt, now)
      : exhaustedWindowResetAt(getCachedRateLimits(provider, candidate.id));
    if (reset != null && reset > now) until = until == null ? reset : Math.min(until, reset);
  }
  return until;
}

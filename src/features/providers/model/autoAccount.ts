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
  providerAccounts,
  supportsAccountProfiles,
  type ProviderAccountProvider,
} from "./providerAccounts";
import { getCachedRateLimits, loadRateLimits } from "./rateLimitsCache";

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

type SmokeAccount = { plan?: string; headroom?: number | null };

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

/** Every account of `provider` as the picker sees it, from caches only. */
export function accountCandidates(
  provider: ProviderAccountProvider,
  now = Date.now(),
): PickCandidate[] {
  const smoke = smokeAccounts();
  return providerAccounts(provider).map((account) => {
    const key = `${provider}:${account.id}`;
    const headroom = smoke
      ? (smoke[key]?.headroom ?? null)
      : accountHeadroom(getCachedRateLimits(provider, account.id), now);
    return {
      id: account.id,
      label: account.label,
      plan: cachedAccountPlan(provider, account.id),
      headroom,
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
): AccountPick | null {
  if (!supportsAccountProfiles(provider)) return null;
  if (!autoAccountEnabled(provider) && exclude.length === 0) return null;
  const candidates = accountCandidates(provider);
  if (candidates.length < 2) return null;
  return pickAccount({ provider, candidates, role, exclude });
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

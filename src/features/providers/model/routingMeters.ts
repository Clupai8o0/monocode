/** Window-only adapters. Reading usage must never start a fetch. */
import { cachedRoutingSettings } from "../../agent-app/data/operatorPolicyStore";
import type { MeterReading } from "../../orchestration/model/routingPolicy";
import type { HarnessId, Session } from "../../sessions/model/session";
import { accountReadings, autoAccountSettings, harnessQuotaUntil, resolveRequestedAccount, subscribeAccountPlans } from "./autoAccount";
import { lastCursorUsage, subscribeCursorUsage } from "./cursorUsage";
import { poolHeadroom, routingFromMeters, staleQuota, type HarnessMeters } from "./harnessQuotaSnapshot";
import { lastHarnessUsage, subscribeHarnessUsage, type HarnessUsagePool } from "./harnessUsage";
import { selectedProviderAccountId, subscribeProviderAccounts } from "./providerAccounts";
import { DAILY_WINDOW_MINUTES, MONTHLY_WINDOW_MINUTES, WEEKLY_WINDOW_MINUTES } from "./rateLimits";
import { subscribeRateLimits } from "./rateLimitsCache";

type Pool = Omit<HarnessUsagePool, "id">;

/** Measured from when the reading was taken, so its window length never changes while the reading stands. */
function poolMinutes(pool: Pool, count: number, readAt: number): number | null {
  if (pool.label === "Weekly") return WEEKLY_WINDOW_MINUTES;
  if (pool.label === "Monthly") return MONTHLY_WINDOW_MINUTES;
  if (count < 2 || pool.label === "5h" || pool.resetsAt == null) return null;
  const minutes = (pool.resetsAt - readAt) / 60_000;
  return minutes > DAILY_WINDOW_MINUTES
    ? Math.ceil(minutes / WEEKLY_WINDOW_MINUTES) * WEEKLY_WINDOW_MINUTES : null;
}

export function poolReadings(pools: readonly Pool[], updatedAt: number, now: number): MeterReading[] {
  const groups = new Map<string, Pool[]>();
  for (const pool of pools) {
    const list = groups.get(pool.group) ?? [];
    list.push(pool);
    groups.set(pool.group, list);
  }
  return Array.from(groups, ([id, list]) => {
    const long = list.reduce((a, b) => (b.resetsAt ?? 0) > (a.resetsAt ?? 0) ? b : a);
    const headroom = poolHeadroom(list, now, updatedAt);
    return {
      id, label: id, usedPercent: long.usedPercent, resetsAt: long.resetsAt,
      windowMinutes: poolMinutes(long, list.length, updatedAt), headroom, updatedAt,
    };
  });
}

/**
 * A protected plan's readings from the last saved snapshot (set by the snapshot
 * writer at start). The window uses them until it has a reading of its own, so
 * a restart, or a usage check that fails, never lifts the reserve.
 */
let carried: HarnessMeters = {};

export function setCarriedMeters(meters: HarnessMeters) {
  carried = meters;
}

export function cachedMeters(now: number, cwd?: string, useCarried = true): HarnessMeters {
  const meters: HarnessMeters = {
    claude: accountReadings("claude", now, cwd),
    codex: accountReadings("codex", now, cwd),
  };
  const cursor = lastCursorUsage();
  if (cursor?.bars.length) {
    const bar = cursor.bars.reduce((a, b) => b.usedPercent > a.usedPercent ? b : a);
    meters.cursor = [{
      id: "cursor", label: bar.label, usedPercent: bar.usedPercent, resetsAt: bar.resetsAt,
      windowMinutes: MONTHLY_WINDOW_MINUTES, headroom: 100 - bar.usedPercent, updatedAt: cursor.checkedAt,
    }];
  }
  for (const harness of ["antigravity", "grok", "opencode"] as const) {
    const usage = lastHarnessUsage(harness);
    if (usage) meters[harness] = poolReadings(usage.pools, usage.updatedAt, now);
  }
  if (useCarried) {
    for (const harness of Object.keys(carried) as HarnessId[]) {
      const rows = carried[harness];
      if (!meters[harness] && rows?.length) meters[harness] = rows.map((row) => ({ ...row }));
    }
  }
  return meters;
}

export function windowRouting(
  cwd: string, now = Date.now(), settings = cachedRoutingSettings(),
  quota?: (harness: HarnessId, cwd: string, model?: string) => number | null | undefined,
  options: { review?: boolean; account?: string; source?: Pick<Session, "harness" | "providerAccountId"> } = {},
) {
  const meters = cachedMeters(now, cwd);
  const quotaUntil = (harness: HarnessId, model?: string) => {
    const until = quota ? quota(harness, cwd, model) : harnessQuotaUntil(harness, now, cwd, model);
    return until === null && staleQuota(meters, harness, now) ? undefined : until;
  };
  const auto = autoAccountSettings();
  const inherited: Partial<Record<HarnessId, string>> = {};
  for (const provider of ["claude", "codex"] as const) {
    if (options.account !== undefined) {
      // The chosen harness validates the request at launch. Other providers may
      // not have that profile and cannot promote a different login in its place.
      const source = options.source;
      auto[provider] = false;
      try {
        inherited[provider] = resolveRequestedAccount({
          provider, requested: options.account, role: "worker", cwd,
          sourceAccountId: (source?.harness === provider ? source.providerAccountId : undefined)
            ?? selectedProviderAccountId(provider, cwd),
        })?.id;
      } catch {
        inherited[provider] = options.account;
      }
    } else if (!auto[provider] && !options.review) {
      // The engine scores the login the asking session runs on; the window must score the same one.
      const source = options.source;
      inherited[provider] = (source?.harness === provider ? source.providerAccountId : undefined)
        ?? selectedProviderAccountId(provider, cwd);
    }
  }
  return { ...routingFromMeters(meters, settings, now, auto, { inherited }), quotaUntil };
}

export function subscribeRoutingMeters(listener: () => void) {
  const stops = [
    subscribeRateLimits(listener), subscribeHarnessUsage(listener), subscribeCursorUsage(listener),
    subscribeProviderAccounts(listener), subscribeAccountPlans(listener),
  ];
  return () => { for (const stop of stops) stop(); };
}

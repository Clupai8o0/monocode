import { poolsQuotaUntil } from "./harnessQuotaSnapshot";
import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";
import {
  execChild,
  resolveAntigravityBinary,
  resolveGrokBinary,
} from "../../../integrations/harness/core/child";
import { homeDir } from "../../../platform/tauri/fs";
import { RATE_LIMIT_MIN_REFETCH_MS } from "./rateLimits";

export type UsageHarness = "antigravity" | "grok" | "opencode";
export type HarnessUsagePool = {
  id: string;
  group: string;
  label: string;
  usedPercent: number;
  resetsAt: number | null;
};
export type HarnessUsage = {
  harness: UsageHarness;
  status: "idle" | "fetching" | "ok" | "none" | "error";
  pools: HarnessUsagePool[];
  note: string | null;
  lastLimitAt: number | null;
  updatedAt: number;
};

type ParsedUsage = Pick<HarnessUsage, "status" | "pools" | "note">;
type Fetchers = Record<UsageHarness, () => Promise<string>>;
const LAST_LIMIT_KEY = "monocode.harnessLastLimit.v1";
const SMOKE_KEY = "monocode.smoke.openrouterKey";
const current = new Map<UsageHarness, HarnessUsage>();
const lastSuccess = new Map<UsageHarness, HarnessUsage>();
const pending = new Map<UsageHarness, Promise<void>>();
const listeners = new Set<() => void>();

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function percent(value: number): number {
  return Math.min(100, Math.max(0, value));
}

function epochMs(value: unknown): number | null {
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric)) return epochMs(numeric);
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return finite(value) ? (Math.abs(value) < 1e12 ? value * 1000 : value) : null;
}

function readJson(body: string): Record<string, unknown> | null {
  try {
    return record(JSON.parse(body));
  } catch {
    return null;
  }
}

function noData(): ParsedUsage {
  return { status: "none", pools: [], note: "No usage data" };
}

function windowLabel(value: unknown): string | null {
  if (value === "5h") return "5h";
  if (value === "weekly") return "Weekly";
  if (value === "monthly") return "Monthly";
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

export function parseAgyQuota(stdout: string): ParsedUsage {
  const parsed = readJson(stdout);
  if (!parsed) {
    if (/^(?:error\b|fatal\b|failed\b)/i.test(stdout.trim())) {
      return {
        status: "error",
        pools: [],
        note: stdout.trim().split("\n")[0].slice(0, 160),
      };
    }
    return noData();
  }
  const groups = record(record(parsed.command)?.data)?.groups;
  if (!Array.isArray(groups)) return noData();
  const pools: HarnessUsagePool[] = [];
  for (const rawGroup of groups) {
    const group = record(rawGroup);
    if (typeof group?.name !== "string" || !Array.isArray(group.buckets))
      continue;
    const groupPools: HarnessUsagePool[] = [];
    for (const rawBucket of group.buckets) {
      const bucket = record(rawBucket);
      if (
        bucket?.disabled === true ||
        typeof bucket?.id !== "string" ||
        !finite(bucket.remaining_fraction)
      )
        continue;
      const label = windowLabel(bucket.window);
      if (!label) continue;
      groupPools.push({
        id: bucket.id,
        group: group.name.replace(/ models$/i, ""),
        label,
        usedPercent: percent((1 - bucket.remaining_fraction) * 100),
        resetsAt: epochMs(bucket.reset_time),
      });
    }
    const order = (label: string) => ["5h", "Weekly", "Monthly"].indexOf(label);
    pools.push(...groupPools.sort((a, b) => order(a.label) - order(b.label)));
  }
  return pools.length ? { status: "ok", pools, note: null } : noData();
}

export function parseGrokUsage(stdout: string): ParsedUsage {
  const parsed = readJson(stdout);
  if (!parsed) return noData();
  const limits = Array.isArray(parsed.limits) ? parsed.limits : [parsed];
  const pools: HarnessUsagePool[] = [];
  for (const [index, rawLimit] of limits.entries()) {
    const limit = record(rawLimit);
    if (!limit) continue;
    let used = [limit.used_percent, limit.usedPercent, limit.percent_used].find(
      finite,
    );
    if (
      used === undefined &&
      finite(limit.used) &&
      finite(limit.limit) &&
      limit.limit > 0
    ) {
      used = (limit.used / limit.limit) * 100;
    }
    if (!finite(used)) continue;
    pools.push({
      id:
        typeof limit.id === "string"
          ? limit.id
          : index === 0
            ? "grok-plan"
            : `grok-plan-${index + 1}`,
      group: "Plan",
      label: windowLabel(limit.window) ?? windowLabel(limit.name) ?? "Plan",
      usedPercent: percent(used),
      resetsAt: epochMs(limit.resets_at ?? limit.reset_time ?? limit.resetsAt),
    });
  }
  return pools.length ? { status: "ok", pools, note: null } : noData();
}

export function parseOpenRouterKey(body: string): ParsedUsage {
  const data = record(readJson(body)?.data);
  if (!data || !finite(data.usage) || data.usage < 0) return noData();
  if (data.limit === null) {
    return {
      status: "ok",
      pools: [],
      note: `$${data.usage.toFixed(2)} spent, no limit`,
    };
  }
  if (!finite(data.limit) || data.limit <= 0) return noData();
  const remaining = finite(data.limit_remaining)
    ? data.limit_remaining
    : Math.max(0, data.limit - data.usage);
  return {
    status: "ok",
    pools: [
      {
        id: "openrouter-credits",
        group: "OpenRouter",
        label: "Credits",
        usedPercent: finite(data.limit_remaining)
          ? percent((1 - data.limit_remaining / data.limit) * 100)
          : percent((data.usage / data.limit) * 100),
        resetsAt: null,
      },
    ],
    note: `$${remaining.toFixed(2)} left`,
  };
}

function readStorage(key: string): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value =
      typeof localStorage.getItem === "function"
        ? localStorage.getItem(key)
        : (localStorage as unknown as Record<string, unknown>)[key];
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
}

function lastLimits(): Record<string, number> {
  const parsed = readJson(readStorage(LAST_LIMIT_KEY) ?? "{}");
  const limits: Record<string, number> = Object.create(null);
  for (const [harness, value] of Object.entries(parsed ?? {})) {
    if (finite(value)) limits[harness] = value;
  }
  return limits;
}

export function lastHarnessLimit(h: string): number | null {
  return lastLimits()[h] ?? null;
}

function publish(value: HarnessUsage): void {
  current.set(value.harness, value);
  if (value.status === "ok") lastSuccess.set(value.harness, value);
  for (const listener of listeners) listener();
}

/** Keep a failed refresh visible to the UI without losing the last measured pools. */
export function lastHarnessUsage(h: UsageHarness) {
  return lastSuccess.get(h);
}

function isUsageHarness(h: string): h is UsageHarness {
  return h === "antigravity" || h === "grok" || h === "opencode";
}

export function recordHarnessLimit(h: string, at = Date.now()): void {
  if (!finite(at)) return;
  try {
    localStorage.setItem(
      LAST_LIMIT_KEY,
      JSON.stringify({ ...lastLimits(), [h]: at }),
    );
  } catch {
    // A restricted webview can still update the in-memory meter.
  }
  if (isUsageHarness(h)) publish({ ...getHarnessUsage(h), lastLimitAt: at });
}

export function getHarnessUsage(h: UsageHarness): HarnessUsage {
  let value = current.get(h);
  if (!value) {
    value = {
      harness: h,
      status: "idle",
      pools: [],
      note: null,
      lastLimitAt: lastHarnessLimit(h),
      updatedAt: 0,
    };
    current.set(h, value);
  }
  return value;
}

export function subscribeHarnessUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useHarnessUsage(h: UsageHarness): HarnessUsage {
  return useSyncExternalStore(
    subscribeHarnessUsage,
    () => getHarnessUsage(h),
    () => getHarnessUsage(h),
  );
}

/**
 * Usage comes from the resolved agy CLI, or the CLI beside a legacy ACP server.
 */
export function agyCliPath(acpServer: string): string {
  if (acpServer === "agy" || acpServer.endsWith("/agy")) return acpServer;
  const slash = acpServer.lastIndexOf("/");
  return slash >= 0 ? `${acpServer.slice(0, slash + 1)}agy` : "agy";
}

const fetchers: Fetchers = {
  antigravity: async () => {
    const { path } = await resolveAntigravityBinary();
    return execChild(
      agyCliPath(path),
      ["-p", "/quota", "--output-format", "json"],
      await homeDir(),
      "antigravity",
    );
  },
  grok: async () => {
    const { path } = await resolveGrokBinary();
    return execChild(path, ["usage", "--json"], await homeDir(), "grok");
  },
  opencode: () => invoke<string>("openrouter_key_status"),
};

export function setHarnessUsageFetchers(partial: Partial<Fetchers>): void {
  Object.assign(fetchers, partial);
}

const parsers: Record<UsageHarness, (body: string) => ParsedUsage> = {
  antigravity: parseAgyQuota,
  grok: parseGrokUsage,
  opencode: parseOpenRouterKey,
};

export function loadHarnessUsage(
  h: UsageHarness,
  force = false,
): Promise<void> {
  const inflight = pending.get(h);
  if (inflight) return inflight;
  const cached = getHarnessUsage(h);
  const seed = h === "opencode" ? readStorage(SMOKE_KEY) : null;
  if (
    seed === null &&
    !force &&
    cached.status !== "idle" &&
    Date.now() - cached.updatedAt < RATE_LIMIT_MIN_REFETCH_MS
  ) {
    return Promise.resolve();
  }
  if (cached.status === "idle") publish({ ...cached, status: "fetching" });
  const task = Promise.resolve()
    .then(() => seed ?? fetchers[h]())
    .then((body) => {
      publish({
        ...getHarnessUsage(h),
        ...parsers[h](body),
        updatedAt: Date.now(),
      });
    })
    .catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      const missingKey = h === "opencode" && /^no key$/i.test(message.trim());
      const refusal =
        h === "grok" &&
        /can['’]t show your plan['’]s usage here yet/i.test(message);
      publish({
        ...getHarnessUsage(h),
        status: missingKey || refusal ? "none" : "error",
        pools: [],
        note: missingKey
          ? "No OpenRouter key"
          : refusal
            ? "No usage data"
            : message,
        updatedAt: Date.now(),
      });
    })
    .finally(() => {
      pending.delete(h);
    });
  pending.set(h, task);
  return task;
}

export function harnessUsageQuotaUntil(
  h: string,
  now = Date.now(),
  nativeModel?: string,
): number | null | undefined {
  if (!isUsageHarness(h)) return undefined;
  const usage = lastHarnessUsage(h);
  if (!usage) return undefined;
  // One rule with the engine (harnessQuotaSnapshot), so window and engine agree.
  return poolsQuotaUntil(h, usage.pools, now, nativeModel, usage.updatedAt);
}

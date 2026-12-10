import { useEffect, useState } from "react";
import { powerTimer } from "../../features/power/model/powerTimers";
import {
  loadHarnessUsage,
  useHarnessUsage,
  type HarnessUsage,
  type HarnessUsagePool,
  type UsageHarness,
} from "../../features/providers/model/harnessUsage";
import {
  clampUsedPercent,
  formatResetDuration,
  formatUsagePercent,
  RATE_LIMIT_POLL_MS,
} from "../../features/providers/model/rateLimits";
import { barClass } from "../../features/providers/ui/ProviderAccountUsage";
import { HARNESS_LABEL } from "../../features/sessions/model/session";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import type { UsageChipVariant } from "./UsageProviderChip";

const CLOCK_MS = 30_000;

const ROOT_CLASSES: Record<UsageChipVariant, string> = {
  footer:
    "-mx-1 inline-flex h-5 max-w-none shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1 text-content/55",
  inset:
    "inline-flex h-5 max-w-none shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full px-2 text-content/55",
  composer:
    "inline-flex h-6.5 max-w-none shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-1.5 text-content/55",
};

export type GroupedHarnessPools = {
  group: string;
  pools: HarnessUsagePool[];
};

export function groupHarnessPools(
  pools: readonly HarnessUsagePool[],
): GroupedHarnessPools[] {
  const map = new Map<string, HarnessUsagePool[]>();
  for (const pool of pools) {
    let list = map.get(pool.group);
    if (!list) {
      list = [];
      map.set(pool.group, list);
    }
    list.push(pool);
  }
  return Array.from(map, ([group, grouped]) => ({ group, pools: grouped }));
}

export function formatRelativeAge(elapsedMs: number): string {
  const clamped = Math.max(0, elapsedMs);
  const totalMins = Math.floor(clamped / 60_000);
  if (totalMins < 1) return "just now";
  if (totalMins < 60) return `${totalMins}m ago`;
  const totalHours = Math.floor(totalMins / 60);
  if (totalHours < 24) return `${totalHours}h ago`;
  const days = Math.floor(totalHours / 24);
  return `${days}d ago`;
}

export function formatHarnessStatusNote(
  usage: Pick<HarnessUsage, "note" | "lastLimitAt">,
  now: number,
): string {
  const base = usage.note?.trim() || "No usage data";
  if (usage.lastLimitAt != null) {
    return `${base} · last limit ${formatRelativeAge(now - usage.lastLimitAt)}`;
  }
  return base;
}

export function formatPoolTooltip(
  pool: HarnessUsagePool,
  now: number,
  showRemaining: boolean,
): string {
  const used = clampUsedPercent(pool.usedPercent);
  const shown = showRemaining ? 100 - used : used;
  const pct = `${formatUsagePercent(shown)} ${showRemaining ? "left" : "used"}`;
  const name =
    pool.group && pool.group !== pool.label
      ? `${pool.group} ${pool.label}`
      : pool.label;
  if (pool.resetsAt != null && pool.resetsAt > now) {
    return `${name}: ${pct}, resets in ${formatResetDuration(pool.resetsAt - now)}`;
  }
  return `${name}: ${pct}`;
}

function shortGroupLabel(group: string): string {
  if (/^claude\b/i.test(group)) return "Claude";
  return group;
}

function compactPoolLabel(label: string): string {
  if (label === "Weekly") return "wk";
  if (label === "Monthly") return "mo";
  return label;
}

/**
 * Compact footer usage chip for Antigravity, Grok Build, and OpenCode
 * (OpenRouter). Shows grouped mini meters when pools exist, or the status note
 * and last recorded limit time when none are reported.
 */
export function HarnessUsageChip({
  harness,
  variant = "footer",
}: {
  harness: UsageHarness;
  variant?: UsageChipVariant;
}) {
  const usage = useHarnessUsage(harness);
  const showRemaining = useShowRemainingUsage();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void loadHarnessUsage(harness);
    return powerTimer(
      () => void loadHarnessUsage(harness, true),
      RATE_LIMIT_POLL_MS,
      "poll",
    );
  }, [harness]);

  useEffect(() => {
    return powerTimer(() => setNow(Date.now()), CLOCK_MS, "clock");
  }, []);

  const pools =
    usage.status === "ok" || usage.status === "fetching" ? usage.pools : [];
  const groups = groupHarnessPools(pools);
  const loading =
    pools.length === 0 &&
    (usage.status === "idle" || usage.status === "fetching");
  const statusText = loading ? "Usage…" : formatHarnessStatusNote(usage, now);

  const rootTitle =
    pools.length > 0
      ? (usage.note ??
        pools
          .map((pool) => formatPoolTooltip(pool, now, showRemaining))
          .join(" · "))
      : statusText;

  return (
    <span
      data-harness-usage={harness}
      className={ROOT_CLASSES[variant]}
      title={rootTitle}
    >
      <HarnessIcon harness={harness} className="size-3 shrink-0" />
      <span className="shrink-0">{HARNESS_LABEL[harness]}</span>
      {groups.length > 0 ? (
        <span className="flex min-w-0 items-center gap-2.5 tabular-nums">
          {groups.map(({ group, pools: groupPools }) => {
            const showGroupName =
              groups.length > 1 || (group !== "" && group !== "Plan");
            return (
              <span
                key={group}
                data-usage-group={group}
                className="inline-flex items-center gap-1.5"
              >
                {showGroupName ? (
                  <span className="text-content/60">
                    {shortGroupLabel(group)}
                  </span>
                ) : null}
                {groupPools.map((pool) => {
                  const used = clampUsedPercent(pool.usedPercent);
                  const shown = showRemaining ? 100 - used : used;
                  const pctLabel = `${formatUsagePercent(shown)} ${showRemaining ? "left" : "used"}`;
                  const tooltip = formatPoolTooltip(pool, now, showRemaining);
                  return (
                    <span
                      key={pool.id}
                      data-pool={pool.id}
                      className="inline-flex items-center gap-1"
                      title={tooltip}
                    >
                      <span className="text-content/40">
                        {compactPoolLabel(pool.label)}
                      </span>
                      <span className="sr-only">{pctLabel}</span>
                      <span
                        className="h-1 w-6 shrink-0 overflow-hidden rounded-full bg-content/10"
                        aria-hidden
                      >
                        <span
                          className={`block h-full rounded-full transition-[width] duration-300 ${barClass(used)}`}
                          style={{ width: `${shown}%` }}
                        />
                      </span>
                    </span>
                  );
                })}
              </span>
            );
          })}
          {usage.note ? (
            <span className="truncate text-content/45">{usage.note}</span>
          ) : null}
        </span>
      ) : (
        <span
          className={`truncate ${loading ? "text-content/40" : "text-content/45"}`}
        >
          {statusText}
        </span>
      )}
    </span>
  );
}

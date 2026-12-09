import { useEffect, useState } from "react";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import {
  clampUsedPercent,
  formatResetDuration,
  formatUsagePercent,
} from "../../features/providers/model/rateLimits";
import { barClass } from "../../features/providers/ui/ProviderAccountUsage";
import {
  CURSOR_USAGE_MAX_AGE_MS,
  loadCursorUsage,
  useCursorUsage,
  type CursorUsageBar,
} from "../../features/providers/model/cursorUsage";
import { powerTimer } from "../../features/power/model/powerTimers";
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

/**
 * Cursor plan meters in the session footer. Auto tracks first-party models;
 * API tracks third-party spend against the same Cursor billing cycle.
 */
export function CursorUsageChip({
  variant = "footer",
}: {
  variant?: UsageChipVariant;
}) {
  const usage = useCursorUsage();
  const showRemaining = useShowRemainingUsage();
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    void loadCursorUsage();
    // Spending moves while a session runs; refresh once the cached answer is stale.
    return powerTimer(() => void loadCursorUsage(true), CURSOR_USAGE_MAX_AGE_MS, "poll");
  }, []);

  useEffect(() => {
    return powerTimer(() => setNow(Date.now()), CLOCK_MS, "clock");
  }, []);

  const bars = usage.status === "ok" ? usage.bars : [];
  const title =
    usage.status === "ok"
      ? (usage.detail ?? "Cursor plan usage")
      : usage.status === "unavailable" || usage.status === "error"
        ? usage.message
        : "Loading Cursor usage…";

  return (
    <span data-cursor-usage="" className={ROOT_CLASSES[variant]} title={title}>
      <HarnessIcon harness="cursor" className="size-3 shrink-0" />
      <span className="shrink-0">Cursor</span>
      {bars.length > 0 ? (
        <CursorPoolBars bars={bars} now={now} showRemaining={showRemaining} />
      ) : (
        <span className="truncate text-content/45">
          {usage.status === "unavailable" || usage.status === "error"
            ? usage.message
            : "…"}
        </span>
      )}
    </span>
  );
}

function CursorPoolBars({
  bars,
  now,
  showRemaining,
}: {
  bars: CursorUsageBar[];
  now: number;
  showRemaining: boolean;
}) {
  return (
    <span className="flex min-w-0 items-center gap-1.5 tabular-nums">
      {bars.map((bar, index) => {
        const used = clampUsedPercent(bar.usedPercent);
        const shown = showRemaining ? 100 - used : used;
        const pctLabel = `${formatUsagePercent(shown)} ${showRemaining ? "left" : "used"}`;
        return (
          <span
            key={bar.label}
            data-pool={bar.label}
            className="inline-flex items-center gap-1"
            title={`${bar.label}: ${pctLabel}`}
          >
            {index > 0 ? (
              <span className="text-content/25" aria-hidden>
                ·
              </span>
            ) : null}
            <span className="text-content/45">{bar.label}</span>
            <span className="sr-only">{pctLabel}</span>
            <span
              className="h-1 w-8 shrink-0 overflow-hidden rounded-full bg-content/10"
              aria-hidden
            >
              <span
                className={`block h-full rounded-full transition-[width] duration-300 ${barClass(used)}`}
                style={{ width: `${shown}%` }}
              />
            </span>
            {bar.resetsAt != null && bar.resetsAt > now ? (
              <span>{formatResetDuration(bar.resetsAt - now)}</span>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

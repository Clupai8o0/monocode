import {
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import {
  clampUsedPercent,
  formatResetDuration,
  formatUsagePercent,
  formatWindowLabel,
  type ProviderRateLimits,
} from "../../features/providers/model/rateLimits";
import {
  loadRateLimits,
  useCachedRateLimits,
} from "../../features/providers/model/rateLimitsCache";
import {
  providerAccounts,
  subscribeProviderAccounts,
  type ProviderAccount,
} from "../../features/providers/model/providerAccounts";
import {
  loadCursorUsage,
  useCursorUsage,
} from "../../features/providers/model/cursorUsage";
import {
  loadHarnessUsage,
  useHarnessUsage,
  type UsageHarness,
} from "../../features/providers/model/harnessUsage";
import {
  getHarnessAvailabilitySnapshot,
  isHarnessAvailable,
  subscribeHarnessAvailability,
} from "../../integrations/harness/core/availability";
import {
  formatHarnessStatusNote,
  groupHarnessPools,
} from "./HarnessUsageChip";
import {
  meterAccountName,
  useMeterAccounts,
} from "../../features/providers/model/meterAccounts";
import { barClass } from "../../features/providers/ui/ProviderAccountUsage";
import { useShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { powerTimer } from "../../features/power/model/powerTimers";
import type { HarnessId } from "../../features/sessions/model/session";
import { HarnessIcon } from "../../features/sessions/ui/HarnessIcon";
import { Gauge, RefreshCw } from "../../shared/ui/icons";
import { Popover, type PopoverDismissReason } from "../../shared/ui/Popover";
import { USAGE_CHIP_CLASSES, type UsageChipVariant } from "./UsageProviderChip";

const CLOCK_MS = 30_000;

const USAGE_HARNESSES: readonly { harness: UsageHarness; name: string }[] = [
  { harness: "antigravity", name: "Antigravity" },
  { harness: "grok", name: "Grok Build" },
  { harness: "opencode", name: "OpenCode" },
];

type UsageBar = {
  id?: string;
  label: string;
  usedPercent: number;
  resetsAt: number | null;
};

/**
 * Footer button that opens a single overview of usage across every Claude,
 * Codex (including meter-only seats), and Cursor account.
 */
export function AllUsageChip({
  variant = "footer",
  className,
}: {
  variant?: UsageChipVariant;
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);

  const dismiss = (reason: PopoverDismissReason) => {
    setOpen(false);
    if (reason === "escape") {
      requestAnimationFrame(() => trigger.current?.focus());
    }
  };

  return (
    <>
      <button
        ref={trigger}
        type="button"
        data-all-usage=""
        className={className ?? USAGE_CHIP_CLASSES[variant]}
        aria-label="Usage on every account"
        aria-expanded={open}
        aria-haspopup="dialog"
        title="Usage on every account"
        onClick={() => setOpen((value) => !value)}
      >
        <Gauge className="size-3 shrink-0" strokeWidth={1.75} aria-hidden />
        <span>All</span>
      </button>
      {open ? (
        <Popover
          anchor={trigger}
          side="top"
          align="start"
          gap={7}
          width={360}
          maxHeight={520}
          autoFocus
          onDismiss={dismiss}
          role="dialog"
          aria-label="Usage on every account"
          tabIndex={-1}
          className="overflow-y-auto p-3 font-sans text-[11px] text-content"
        >
          <AllUsagePanel />
        </Popover>
      ) : null}
    </>
  );
}

function useAccounts(provider: "claude" | "codex"): ProviderAccount[] {
  const snapshot = useSyncExternalStore(
    subscribeProviderAccounts,
    () => JSON.stringify(providerAccounts(provider)),
    () => "[]",
  );
  return useMemo(() => JSON.parse(snapshot) as ProviderAccount[], [snapshot]);
}

export function AllUsagePanel() {
  const claude = useAccounts("claude");
  const codex = useAccounts("codex");
  const meters = useMeterAccounts();
  const [now, setNow] = useState(() => Date.now());

  const visibleMeters = useMemo(() => {
    const configuredIds = new Set(codex.map((account) => account.id));
    return meters.filter(
      (meter) => meter.provider === "codex" && !configuredIds.has(meter.id),
    );
  }, [codex, meters]);

  const refresh = (force: boolean) => {
    setNow(Date.now());
    for (const account of claude) {
      void loadRateLimits("claude", account.id, force);
    }
    for (const account of codex) {
      void loadRateLimits("codex", account.id, force);
    }
    for (const meter of visibleMeters) {
      void loadRateLimits("codex", meter.id, force);
    }
    void loadCursorUsage(force);
    for (const { harness } of USAGE_HARNESSES) {
      void loadHarnessUsage(harness, force);
    }
  };

  // Load on open and whenever the account list changes; cached answers stay cheap.
  const refreshRef = useRef(refresh);
  refreshRef.current = refresh;
  const accountKey = useMemo(
    () =>
      [...claude, ...codex, ...visibleMeters]
        .map((account) => `${account.provider}:${account.id}`)
        .join(","),
    [claude, codex, visibleMeters],
  );
  useEffect(() => {
    refreshRef.current(false);
  }, [accountKey]);

  useEffect(() => {
    return powerTimer(() => setNow(Date.now()), CLOCK_MS, "clock");
  }, []);

  return (
    <div className="flex flex-col gap-3.5">
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[12px] font-medium tracking-[-0.01em] text-content">
          Usage on every account
        </h2>
        <button
          type="button"
          aria-label="Refresh all usage"
          title="Refresh all usage"
          onClick={() => refresh(true)}
          className="grid size-6 shrink-0 place-items-center rounded-md text-content/45 transition-[background-color,color,transform] duration-150 hover:bg-content/10 hover:text-content focus-visible:outline-2 focus-visible:outline-accent active:scale-[0.95]"
        >
          <RefreshCw className="size-3.5" strokeWidth={1.75} aria-hidden />
        </button>
      </div>

      <UsageSection name="Claude Code" harness="claude">
        {claude.map((account) => (
          <AccountUsageRow
            key={account.id}
            provider="claude"
            id={account.id}
            label={account.label}
            now={now}
          />
        ))}
      </UsageSection>

      <UsageSection name="Codex" harness="codex">
        {codex.map((account) => (
          <AccountUsageRow
            key={account.id}
            provider="codex"
            id={account.id}
            label={account.label}
            now={now}
          />
        ))}
        {visibleMeters.map((meter) => (
          <AccountUsageRow
            key={meter.id}
            provider="codex"
            id={meter.id}
            label={meterAccountName(meter)}
            meterOnly
            now={now}
          />
        ))}
      </UsageSection>

      <CursorSection now={now} />

      {USAGE_HARNESSES.map(({ harness, name }) => (
        <HarnessSection
          key={harness}
          harness={harness}
          name={name}
          now={now}
        />
      ))}
    </div>
  );
}

function UsageSection({
  name,
  harness,
  children,
}: {
  name: string;
  harness: HarnessId;
  children: ReactNode;
}) {
  return (
    <section aria-label={name} className="flex flex-col gap-1.5">
      <h3 className="flex items-center gap-1.5 text-[10px] font-medium uppercase tracking-wider text-content/40">
        <HarnessIcon harness={harness} className="size-3 shrink-0" />
        <span>{name}</span>
      </h3>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

function windowsOf(limits: ProviderRateLimits): UsageBar[] {
  return [limits.session, limits.weekly, limits.monthly].flatMap((window) =>
    window
      ? [
          {
            label: formatWindowLabel(window.windowMinutes),
            usedPercent: window.usedPercent,
            resetsAt: window.resetsAt,
          },
        ]
      : [],
  );
}

function AccountUsageRow({
  provider,
  id,
  label,
  meterOnly = false,
  now,
}: {
  provider: "claude" | "codex";
  id: string;
  label: string;
  meterOnly?: boolean;
  now: number;
}) {
  const limits = useCachedRateLimits(provider, id);
  const bars = windowsOf(limits);

  return (
    <UsageRow
      rowKey={`${provider}:${id}`}
      label={label}
      meterOnly={meterOnly}
    >
      {bars.length > 0 ? (
        <UsageBars bars={bars} now={now} />
      ) : (
        <StatusNote>
          {limits.status === "idle" || limits.status === "fetching"
            ? "Loading…"
            : (limits.error ??
              (limits.status === "unavailable"
                ? "Unavailable"
                : "No usage reported"))}
        </StatusNote>
      )}
    </UsageRow>
  );
}

function CursorSection({ now }: { now: number }) {
  const usage = useCursorUsage();

  return (
    <UsageSection name="Cursor" harness="cursor">
      {usage.status === "ok" && usage.detail ? (
        <p className="truncate text-[10px] text-content/45" title={usage.detail}>
          {usage.detail}
        </p>
      ) : null}
      <UsageRow rowKey="cursor:default" label="Plan">
        {usage.status === "ok" ? (
          <UsageBars bars={usage.bars} now={now} />
        ) : usage.status === "unavailable" || usage.status === "error" ? (
          <StatusNote>{usage.message}</StatusNote>
        ) : (
          <StatusNote>Loading…</StatusNote>
        )}
      </UsageRow>
    </UsageSection>
  );
}

function HarnessSection({
  harness,
  name,
  now,
}: {
  harness: UsageHarness;
  name: string;
  now: number;
}) {
  useSyncExternalStore(
    subscribeHarnessAvailability,
    getHarnessAvailabilitySnapshot,
    getHarnessAvailabilitySnapshot,
  );
  const usage = useHarnessUsage(harness);
  const available = isHarnessAvailable(harness);

  if (!available && usage.status !== "ok") {
    return null;
  }

  const pools =
    usage.status === "ok" || usage.status === "fetching" ? usage.pools : [];
  const groups = groupHarnessPools(pools);
  const statusText =
    usage.status === "idle" || usage.status === "fetching"
      ? "Loading…"
      : formatHarnessStatusNote(usage, now);

  return (
    <UsageSection name={name} harness={harness}>
      {groups.length > 0 ? (
        <>
          {usage.note ? (
            <p
              className="truncate text-[10px] text-content/45"
              title={usage.note}
            >
              {usage.note}
            </p>
          ) : null}
          {groups.map(({ group, pools: groupPools }) => (
            <UsageRow
              key={group}
              rowKey={`${harness}:${group}`}
              label={group}
            >
              <UsageBars
                bars={groupPools.map((pool) => ({
                  id: pool.id,
                  label: pool.label,
                  usedPercent: pool.usedPercent,
                  resetsAt: pool.resetsAt,
                }))}
                now={now}
              />
            </UsageRow>
          ))}
        </>
      ) : (
        <UsageRow rowKey={`${harness}:default`} label="Plan">
          <StatusNote title={statusText}>{statusText}</StatusNote>
        </UsageRow>
      )}
    </UsageSection>
  );
}

function UsageRow({
  rowKey,
  label,
  meterOnly = false,
  children,
}: {
  rowKey: string;
  label: string;
  meterOnly?: boolean;
  children: ReactNode;
}) {
  return (
    <div
      data-usage-row={rowKey}
      data-meter-account={meterOnly ? "" : undefined}
      className="flex min-w-0 items-center gap-2.5"
    >
      <span className="flex w-32 shrink-0 items-center gap-1.5 min-w-0">
        <span className="truncate text-content/75" title={label}>
          {label}
        </span>
        {meterOnly ? (
          <span className="shrink-0 rounded bg-content/[0.07] px-1 py-px text-[9px] leading-3.5 text-content/45">
            usage only
          </span>
        ) : null}
      </span>
      <span className="min-w-0 flex-1">{children}</span>
    </div>
  );
}

function StatusNote({
  children,
  title,
}: {
  children: ReactNode;
  title?: string;
}) {
  return (
    <span className="block truncate text-content/40" title={title}>
      {children}
    </span>
  );
}

/** A compact bar per window, filled by what is used (or left, per display prefs). */
function UsageBars({ bars, now }: { bars: UsageBar[]; now: number }) {
  const showRemaining = useShowRemainingUsage();
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums">
      {bars.map((bar) => {
        const used = clampUsedPercent(bar.usedPercent);
        const shown = showRemaining ? 100 - used : used;
        const pctLabel = `${formatUsagePercent(shown)} ${showRemaining ? "left" : "used"}`;
        const resetSuffix =
          bar.resetsAt != null && bar.resetsAt > now
            ? `, resets in ${formatResetDuration(bar.resetsAt - now)}`
            : "";
        return (
          <span
            key={bar.id ?? bar.label}
            data-pool={bar.id}
            className="inline-flex items-center gap-1"
            title={`${bar.label}: ${pctLabel}${resetSuffix}`}
          >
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
              <span className="text-content/55">
                {formatResetDuration(bar.resetsAt - now)}
              </span>
            ) : null}
          </span>
        );
      })}
    </span>
  );
}

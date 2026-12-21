import { invoke } from "@tauri-apps/api/core";
import { useSyncExternalStore } from "react";

export type CursorUsageBar = {
  label: "Auto" | "API" | "plan";
  usedPercent: number;
  resetsAt: number | null;
};

export type CursorUsage =
  | {
      status: "ok";
      bars: CursorUsageBar[];
      detail?: string;
      checkedAt: number;
    }
  | { status: "unavailable" | "error"; message: string; checkedAt: number }
  | { status: "idle" | "fetching" };

type RawCursorUsage =
  | { status: "ok"; body: string }
  | { status: "unavailable" | "error"; message: string };

const SMOKE_SEED_KEY = "monocode.smoke.cursorUsage";

/** Each read queries Cursor's usage endpoint, so reopenings reuse a recent answer. */
export const CURSOR_USAGE_MAX_AGE_MS = 5 * 60_000;

/** One object, so `useSyncExternalStore` sees an unchanged snapshot before load. */
const IDLE: CursorUsage = { status: "idle" };

let current: CursorUsage = IDLE;
let lastSuccess: Extract<CursorUsage, { status: "ok" }> | undefined;
let pending: Promise<void> | null = null;
const listeners = new Set<() => void>();

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function percent(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value)
    ? Math.min(100, Math.max(0, value))
    : null;
}

export function epochMs(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string" && value.trim()) {
    const asNumber = Number(value);
    if (Number.isFinite(asNumber)) return asNumber;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

/**
 * Cursor `GetCurrentPeriodUsage`: Auto (first-party) and API (third-party)
 * pools for the current billing cycle. Cycle bounds arrive as epoch-ms strings.
 */
export function parseCursorUsage(body: string): CursorUsage {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body);
  } catch {
    // Malformed responses become a user-visible error state instead of throwing.
    return {
      status: "error",
      message: "Cursor usage response was not JSON",
      checkedAt: Date.now(),
    };
  }
  const data = record(parsed);
  const plan = record(data?.planUsage);
  const resetsAt = epochMs(data?.billingCycleEnd);
  const bars: CursorUsageBar[] = [];
  const auto = percent(plan?.autoPercentUsed);
  if (auto != null) {
    bars.push({ label: "Auto", usedPercent: auto, resetsAt });
  }
  const api = percent(plan?.apiPercentUsed);
  if (api != null) {
    bars.push({ label: "API", usedPercent: api, resetsAt });
  }
  if (bars.length === 0) {
    const total = percent(plan?.totalPercentUsed);
    if (total != null) {
      bars.push({ label: "plan", usedPercent: total, resetsAt });
    }
  }
  if (bars.length === 0) {
    return {
      status: "error",
      message: "Cursor did not report usage",
      checkedAt: Date.now(),
    };
  }
  const detail =
    typeof data?.displayMessage === "string" && data.displayMessage.trim()
      ? data.displayMessage.trim()
      : undefined;
  return { status: "ok", bars, detail, checkedAt: Date.now() };
}

function readSmokeSeed(): string | null {
  try {
    if (typeof localStorage === "undefined") return null;
    const value =
      typeof localStorage.getItem === "function"
        ? localStorage.getItem(SMOKE_SEED_KEY)
        : (localStorage as unknown as Record<string, unknown>)[SMOKE_SEED_KEY];
    return typeof value === "string" ? value : null;
  } catch {
    // Storage can be unavailable in restricted webview or test contexts.
    return null;
  }
}

function publish(value: CursorUsage): void {
  current = value;
  if (value.status === "ok") lastSuccess = value;
  for (const listener of listeners) listener();
}

/** Routing keeps the original timestamp even when the latest refresh failed. */
export function lastCursorUsage() {
  return lastSuccess;
}

export function getCursorUsage(): CursorUsage {
  return current;
}

export function subscribeCursorUsage(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useCursorUsage(): CursorUsage {
  return useSyncExternalStore(subscribeCursorUsage, getCursorUsage, getCursorUsage);
}

/** Read again unless a recent answer is cached; `force` always reads. */
export function loadCursorUsage(force = false): Promise<void> {
  const seed = readSmokeSeed();
  if (seed !== null) {
    publish(parseCursorUsage(seed));
    return Promise.resolve();
  }
  if (pending) return pending;
  if (
    !force &&
    "checkedAt" in current &&
    Date.now() - current.checkedAt < CURSOR_USAGE_MAX_AGE_MS
  ) {
    return Promise.resolve();
  }
  if (!("checkedAt" in current)) {
    publish({ status: "fetching" });
  }
  const task = invoke<RawCursorUsage>("cursor_usage")
    .then((raw) => {
      if (raw.status !== "ok") {
        publish({
          status: raw.status,
          message: raw.message,
          checkedAt: Date.now(),
        });
        return;
      }
      publish(parseCursorUsage(raw.body));
    })
    .catch((error: unknown) => {
      publish({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
        checkedAt: Date.now(),
      });
    })
    .finally(() => {
      pending = null;
    });
  pending = task;
  return task;
}

/** Reset cached Cursor usage between tests. */
export function clearCursorUsageCache(): void {
  pending = null;
  lastSuccess = undefined;
  publish(IDLE);
}

/**
 * Slot 11c, window side: keep `harness-quota.json` (read by the engine's role
 * picks) in step with the usage caches. Writes only when the answer changes,
 * or every 20 minutes so the engine knows the window is still there; it never
 * fetches anything itself.
 */
import { invoke } from "@tauri-apps/api/core";
import { harnessQuotaUntil } from "./autoAccount";
import { getHarnessUsage, subscribeHarnessUsage, type UsageHarness } from "./harnessUsage";
import type { HarnessQuotaSnapshot, QuotaPool } from "./harnessQuotaSnapshot";
import { subscribeRateLimits } from "./rateLimitsCache";
import { subscribeCursorUsage } from "./cursorUsage";

const WHOLE_HARNESSES = ["claude", "codex", "cursor"] as const;
const POOL_HARNESSES: UsageHarness[] = ["antigravity", "grok", "opencode"];
const HEARTBEAT_MS = 20 * 60_000;

export function buildQuotaSnapshot(now = Date.now()): HarnessQuotaSnapshot {
  const until: Record<string, number | null> = {};
  for (const harness of WHOLE_HARNESSES) {
    const value = harnessQuotaUntil(harness, now);
    if (value !== undefined) until[harness] = value;
  }
  const pools: Record<string, QuotaPool[]> = {};
  for (const harness of POOL_HARNESSES) {
    const usage = getHarnessUsage(harness);
    if (usage.status !== "ok" || !usage.pools.length) continue;
    pools[harness] = usage.pools.map(({ group, usedPercent, resetsAt }) => ({ group, usedPercent, resetsAt }));
  }
  return { v: 1, savedAt: now, until, pools };
}

let lastBody = "";
let lastSavedAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;

function flush(save: (text: string) => Promise<unknown>) {
  timer = null;
  const snapshot = buildQuotaSnapshot();
  const body = JSON.stringify({ until: snapshot.until, pools: snapshot.pools });
  if (body === lastBody && snapshot.savedAt - lastSavedAt < HEARTBEAT_MS) return;
  lastBody = body;
  lastSavedAt = snapshot.savedAt;
  void save(JSON.stringify(snapshot)).catch((error: unknown) => {
    console.debug("[monocode] harness quota snapshot", error);
  });
}

/** Start syncing; returns a stop function. Changes are batched for a second. */
export function startQuotaSnapshotSync(
  save: (text: string) => Promise<unknown> = (text) => invoke("harness_quota_save", { text }),
): () => void {
  const schedule = () => {
    if (timer == null) timer = setTimeout(() => flush(save), 1_000);
  };
  const stops = [subscribeRateLimits(schedule), subscribeHarnessUsage(schedule), subscribeCursorUsage(schedule)];
  schedule();
  return () => {
    for (const stop of stops) stop();
    if (timer != null) clearTimeout(timer);
    timer = null;
  };
}

/** Test seam. */
export function resetQuotaSnapshotSync() {
  lastBody = "";
  lastSavedAt = 0;
}

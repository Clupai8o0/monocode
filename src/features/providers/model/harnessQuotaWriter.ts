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
/** Any path inside a Panoptic folder: lets the meter-only Codex seat count. */
const PANOPTIC_CWD = "/panoptic";

export function buildQuotaSnapshot(now = Date.now()): HarnessQuotaSnapshot {
  const until: Record<string, number | null> = {};
  const panopticUntil: Record<string, number | null> = {};
  for (const harness of WHOLE_HARNESSES) {
    const value = harnessQuotaUntil(harness, now);
    if (value !== undefined) until[harness] = value;
    const panoptic = harnessQuotaUntil(harness, now, PANOPTIC_CWD);
    if (panoptic !== undefined) panopticUntil[harness] = panoptic;
  }
  const pools: Record<string, QuotaPool[]> = {};
  for (const harness of POOL_HARNESSES) {
    const usage = getHarnessUsage(harness);
    if (usage.status !== "ok" || !usage.pools.length) continue;
    pools[harness] = usage.pools.map(({ group, usedPercent, resetsAt }) => ({ group, usedPercent, resetsAt }));
  }
  return { v: 1, savedAt: now, until, pools, panopticUntil };
}

let lastBody = "";
let lastSavedAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
/** One save at a time; a change during a save flushes again once it lands. */
let saving = false;
let dirty = false;

function flush(save: (text: string) => Promise<unknown>) {
  timer = null;
  if (saving) {
    dirty = true;
    return;
  }
  const snapshot = buildQuotaSnapshot();
  const body = JSON.stringify({ until: snapshot.until, pools: snapshot.pools, panopticUntil: snapshot.panopticUntil });
  if (body === lastBody && snapshot.savedAt - lastSavedAt < HEARTBEAT_MS) return;
  // Remember the write only once it lands, so a failed save is retried.
  saving = true;
  void save(JSON.stringify(snapshot))
    .then(
      () => {
        lastBody = body;
        lastSavedAt = snapshot.savedAt;
      },
      (error: unknown) => {
        console.debug("[monocode] harness quota snapshot", error);
      },
    )
    .finally(() => {
      saving = false;
      if (dirty) {
        dirty = false;
        flush(save);
      }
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
  // Heartbeat: the engine drops a snapshot older than an hour.
  const heartbeat = setInterval(schedule, HEARTBEAT_MS);
  return () => {
    clearInterval(heartbeat);
    for (const stop of stops) stop();
    if (timer != null) clearTimeout(timer);
    timer = null;
  };
}

/** Test seam. */
export function resetQuotaSnapshotSync() {
  lastBody = "";
  lastSavedAt = 0;
  saving = false;
  dirty = false;
}

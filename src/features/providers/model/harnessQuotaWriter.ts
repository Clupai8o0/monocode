/**
 * Slot 11c, window side: keep `harness-quota.json` (read by the engine's role
 * picks) in step with the usage caches. Writes only when the answer changes,
 * or every 20 minutes so the engine knows the window is still there; it never
 * fetches anything itself.
 */
import { invoke } from "@tauri-apps/api/core";
import { harnessQuotaUntil } from "./autoAccount";
import { getHarnessUsage, subscribeHarnessUsage, type UsageHarness } from "./harnessUsage";
import { parseQuotaSnapshot, type HarnessQuotaSnapshot, type QuotaPool } from "./harnessQuotaSnapshot";
import { getAllRateLimits, subscribeRateLimits } from "./rateLimitsCache";
import { getCursorUsage, subscribeCursorUsage } from "./cursorUsage";

const WHOLE_HARNESSES = ["claude", "codex", "cursor"] as const;
const POOL_HARNESSES: UsageHarness[] = ["antigravity", "grok", "opencode"];
const HEARTBEAT_MS = 20 * 60_000;
/** Any path inside a Panoptic folder: lets the meter-only Codex seat count. */
const PANOPTIC_CWD = "/panoptic";

/** Readings from the last saved snapshot, kept until a fresh one replaces them. */
let carried: Record<string, QuotaPool[]> = {};
/** When the window started: the age of a whole-harness reading its cache gives no time for. */
let startedAt = 0;

/** When this harness's own cache last reported (never another harness's refresh). */
function wholeReadingAt(harness: string): number {
  let at = 0;
  if (harness === "cursor") {
    const usage = getCursorUsage();
    if ("checkedAt" in usage) at = usage.checkedAt;
  } else {
    for (const limits of Object.values(getAllRateLimits())) {
      if (limits.provider === harness && limits.updatedAt > at) at = limits.updatedAt;
    }
  }
  return at || startedAt || Date.now();
}

/** Keep each pool harness's good reading as soon as it arrives. */
function capturePools() {
  for (const harness of POOL_HARNESSES) {
    const usage = getHarnessUsage(harness);
    if (usage.status !== "ok") continue;
    if (!usage.pools.length) {
      delete carried[harness];
      continue;
    }
    carried[harness] = usage.pools.map(({ group, usedPercent, resetsAt }) => ({
      group,
      usedPercent,
      resetsAt,
      updatedAt: usage.updatedAt,
    }));
  }
}
/** Nothing is written until the saved snapshot has been read (or failed to). */
let loaded = true;
const MAX_READING_AGE_MS = 60 * 60_000;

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
    if (usage.status === "ok") {
      if (!usage.pools.length) delete carried[harness];
      if (usage.pools.length) {
        pools[harness] = usage.pools.map(({ group, usedPercent, resetsAt }) => ({
          group,
          usedPercent,
          resetsAt,
          updatedAt: usage.updatedAt,
        }));
        carried[harness] = pools[harness];
      }
      continue;
    }
    // No reading yet (just started) or a failed one: keep the old, unexpired ones.
    const kept = (carried[harness] ?? []).filter((pool) => now - (pool.updatedAt ?? 0) <= MAX_READING_AGE_MS);
    if (kept.length) pools[harness] = kept;
  }
  const untilAt: Record<string, number> = {};
  for (const harness of new Set([...Object.keys(until), ...Object.keys(panopticUntil)])) {
    untilAt[harness] = wholeReadingAt(harness);
  }
  return { v: 1, savedAt: now, until, pools, panopticUntil, untilAt };
}

let lastBody = "";
let lastSavedAt = 0;
let timer: ReturnType<typeof setTimeout> | null = null;
/** One save at a time; a change during a save flushes again once it lands. */
let saving = false;
let dirty = false;

function flush(save: (text: string) => Promise<unknown>) {
  timer = null;
  if (!loaded) return;
  if (saving) {
    dirty = true;
    return;
  }
  const snapshot = buildQuotaSnapshot();
  const body = JSON.stringify({ until: snapshot.until, pools: snapshot.pools, panopticUntil: snapshot.panopticUntil, untilAt: snapshot.untilAt });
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
  load: () => Promise<string | null> = () => invoke<string | null>("harness_quota_load"),
): () => void {
  let stopped = false;
  const schedule = () => {
    if (timer == null) timer = setTimeout(() => flush(save), 1_000);
  };
  loaded = false;
  startedAt = Date.now();
  const stops = [subscribeRateLimits(schedule),
    subscribeHarnessUsage(() => {
      capturePools();
      schedule();
    }),
    subscribeCursorUsage(schedule),];
  // Read the last snapshot first, so a restart with empty caches keeps its readings.
  void load()
    .then((text) => {
      const old = parseQuotaSnapshot(text);
      if (old) {
        carried = Object.fromEntries(
          Object.entries(old.pools).map(([harness, list]) => [
            harness,
            list.map((pool) => ({ ...pool, updatedAt: pool.updatedAt ?? old.savedAt })),
          ]),
        );
      }
    })
    .catch(() => undefined)
    .finally(() => {
      loaded = true;
      if (!stopped) schedule();
    });
  // Heartbeat: the engine drops a snapshot older than an hour.
  const heartbeat = setInterval(schedule, HEARTBEAT_MS);
  return () => {
    stopped = true;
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
  carried = {};
  startedAt = 0;
  loaded = true;
}

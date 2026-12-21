/**
 * Slot 11c, window side: keep `harness-quota.json` (read by the engine's role
 * picks) in step with the usage caches. Writes only when the answer changes,
 * or every 20 minutes so the engine knows the window is still there. The only
 * thing it fetches is a protected plan's usage (Cursor), on that same beat:
 * its reserve needs a reading even when no usage chip is on screen.
 */
import { invoke } from "@tauri-apps/api/core";
import { publicAccountLabel } from "../../accountHealth/model/accountHealth";
import { recordSnapshotSave } from "../../accountHealth/model/healthInputs";
import { currentHealth, currentSignIns, lastHealthCheck, subscribeHealth } from "../../accountHealth/model/healthStore";
export { snapshotError } from "../../accountHealth/model/healthInputs";
import { cachedRoutingSettings, subscribeRoutingSettings } from "../../agent-app/data/operatorPolicyStore";
import { freshReading, MAX_CLOCK_SKEW_MS, meterState } from "../../orchestration/model/routingPolicy";
import { cachedMeters, setCarriedMeters, subscribeRoutingMeters } from "./routingMeters";
import { accountReadings, autoAccountSettings, harnessQuotaUntil } from "./autoAccount";
import { lastHarnessUsage, type UsageHarness } from "./harnessUsage";
import {
  quotaPools,
  meterOnlyAccount,
  parseQuotaSnapshot,
  snapshotHealth,
  snapshotQuotaUntil,
  type HarnessQuotaSnapshot,
  type QuotaPool,
} from "./harnessQuotaSnapshot";
import { getCachedRateLimits } from "./rateLimitsCache";
import { exhaustedWindowResetAt } from "./rateLimits";
import { lastCursorUsage, loadCursorUsage } from "./cursorUsage";

const WHOLE_HARNESSES = ["claude", "codex", "cursor"] as const;
const POOL_HARNESSES: UsageHarness[] = ["antigravity", "grok", "opencode"];
const HEARTBEAT_MS = 20 * 60_000;
/** Any path inside a Panoptic folder: lets the meter-only Codex seat count. */
const PANOPTIC_CWD = "/Users/example/Documents/projects/upwork/panoptic";

/** Readings from the last saved snapshot, kept until a fresh one replaces them. */
let previous: HarnessQuotaSnapshot | null = null;
/** When the window started: the age of a whole-harness reading its cache gives no time for. */
let startedAt = 0;

/**
 * When this harness's reading was taken for one quota table: the oldest of the
 * eligible accounts' own caches (a refresh of one account, or of another
 * harness, never freshens the rest).
 */
function wholeReadingAt(harness: string, now: number, cwd?: string): number {
  let at = 0;
  if (harness === "cursor") {
    at = lastCursorUsage()?.checkedAt ?? 0;
  } else {
    const provider = harness as "claude" | "codex";
    let oldest = Infinity;
    for (const account of accountReadings(provider, now, cwd)) {
      if (account.blocked) continue;
      const stamp = getCachedRateLimits(provider, account.id).updatedAt || startedAt || now;
      if (stamp < oldest) oldest = stamp;
    }
    at = Number.isFinite(oldest) ? oldest : 0;
  }
  return at || startedAt || now;
}

/** Nothing is written until the saved snapshot has been read (or failed to). */
let loaded = true;

function wholeTable(now: number, cwd?: string) {
  const until: Record<string, number | null> = {};
  const untilAt: Record<string, number> = {};
  for (const harness of WHOLE_HARNESSES) {
    const value = harnessQuotaUntil(harness, now, cwd);
    if (value !== undefined) {
      until[harness] = value;
      untilAt[harness] = wholeReadingAt(harness, now, cwd);
      continue;
    }
    // No limit can mean either available capacity or an empty cache. Only
    // the former supersedes an unexpired reading from the previous window.
    if (!previous) continue;
    const saved = snapshotQuotaUntil(previous, harness, undefined, now, cwd);
    if (saved === undefined) continue;
    if (harness === "cursor") {
      if (lastCursorUsage()?.bars.some((bar) => bar.label === "Auto")) continue;
    } else if (accountReadings(harness, now, cwd).some((c) => !c.blocked && (c.headroom ?? 0) > 0)) {
      continue;
    }
    const times = cwd && previous.panopticUntil
      ? previous.panopticUntilAt ?? previous.untilAt
      : previous.untilAt;
    until[harness] = saved;
    untilAt[harness] = times?.[harness] ?? previous.savedAt;
  }
  return { until, untilAt };
}

export function buildQuotaSnapshot(now = Date.now()): HarnessQuotaSnapshot {
  const { until, untilAt } = wholeTable(now);
  const { until: panopticUntil, untilAt: panopticUntilAt } = wholeTable(now, PANOPTIC_CWD);
  const pools: Record<string, QuotaPool[]> = {};
  for (const harness of POOL_HARNESSES) {
    const usage = lastHarnessUsage(harness);
    if (usage) {
      if (usage.pools.length) {
        pools[harness] = usage.pools.map(({ group, usedPercent, resetsAt }) => ({
          group,
          usedPercent,
          resetsAt,
          updatedAt: usage.updatedAt,
        }));
      }
      continue;
    }
    // No successful refresh since startup. Never renew an old pool's timestamp.
    const savedAt = previous?.savedAt ?? 0;
    const kept = quotaPools(previous?.pools[harness] ?? [], now, savedAt);
    if (kept.length) pools[harness] = kept.map((pool) => ({ ...pool, updatedAt: pool.updatedAt ?? savedAt }));
  }
  // Readers without project context must never promote a client-only seat.
  // Without the carried rows: the old-reading rule just below decides which of those are written again.
  const meters = cachedMeters(now, PANOPTIC_CWD, false);
  for (const h of ["claude", "codex"] as const) {
    for (const m of meters[h] ?? []) {
      if (m.label) m.label = publicAccountLabel(m.label);
      if (!m.blocked && meterOnlyAccount(h, m)) {
        m.panopticOnly = true;
        m.blocked = true;
      }
      if (m.headroom === 0) {
        const reset = exhaustedWindowResetAt(getCachedRateLimits(h, m.id));
        if (reset != null && reset > now) m.headroomUntil = reset;
      }
    }
  }
  for (const harness of [...POOL_HARNESSES, "cursor"] as const) {
    const old = previous?.meters?.[harness];
    if (!meters[harness] && old) {
      // An old reading goes, unless it holds a protected plan in reserve until its reset.
      const settings = cachedRoutingSettings();
      const keep = settings.reserve[harness]?.keep;
      meters[harness] = old.filter((m) =>
        freshReading(m.updatedAt, now) || meterState(m, keep, settings, now).reserve);
    }
  }
  for (const h of [...WHOLE_HARNESSES, ...POOL_HARNESSES]) {
    const rows = meters[h];
    if (rows) meters[h] = rows.filter((m) => m.updatedAt <= now + MAX_CLOCK_SKEW_MS);
  }
  // Before this window's first check there is nothing to report. Keep what the last snapshot said:
  // an empty list would read as "checked, nothing wrong".
  const checked = lastHealthCheck() > 0;
  const health = checked ? snapshotHealth(currentHealth()) : previous?.health;
  const signIns = checked ? currentSignIns(now) : previous?.signIns;
  previous = {
    v: 1, savedAt: now, until, pools, panopticUntil, untilAt, panopticUntilAt,
    meters, routing: cachedRoutingSettings(), auto: autoAccountSettings(),
    ...(health ? { health } : {}), ...(signIns ? { signIns } : {}),
  };
  return previous;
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
  const body = JSON.stringify({ ...snapshot, savedAt: 0 });
  if (body === lastBody && snapshot.savedAt - lastSavedAt < HEARTBEAT_MS) return;
  // Remember the write only once it lands, so a failed save is retried.
  saving = true;
  void save(JSON.stringify(snapshot))
    .then(
      () => {
        recordSnapshotSave();
        lastBody = body;
        lastSavedAt = snapshot.savedAt;
      },
      (error: unknown) => {
        recordSnapshotSave(error ?? "Save failed");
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

/** Keep Cursor's reading alive while it is protected; a failed read keeps the last good one. */
function refreshProtectedUsage() {
  if (!cachedRoutingSettings().reserve.cursor) return;
  try {
    void loadCursorUsage().catch(() => undefined);
  } catch {
    // No desktop bridge to ask (a preview or a test): the last reading stands.
  }
}

/** Start syncing; returns a stop function. Changes are batched for a second. */
export function startQuotaSnapshotSync(
  save: (text: string) => Promise<unknown> = (text) => invoke("harness_quota_save", { text }),
  load: () => Promise<string | null> = () => invoke<string | null>("harness_quota_load"),
  refresh: () => void = refreshProtectedUsage,
): () => void {
  let stopped = false;
  const schedule = () => {
    if (timer == null) timer = setTimeout(() => flush(save), 1_000);
  };
  loaded = false;
  startedAt = Date.now();
  const stops = [subscribeRoutingMeters(schedule), subscribeRoutingSettings(schedule), subscribeHealth(schedule)];
  // Read the last snapshot first, so a restart with empty caches keeps its readings.
  void load()
    .then((text) => {
      if (stopped) return;
      const old = parseQuotaSnapshot(text);
      const now = Date.now();
      if (old && freshReading(old.savedAt, now)) previous = old;
      // An old snapshot only hands on its readings; the build keeps the ones still holding a reserve.
      else if (old?.meters && old.savedAt <= now + MAX_CLOCK_SKEW_MS)
        previous = { v: 1, savedAt: old.savedAt, until: {}, pools: {}, meters: old.meters };
      // The window's own picks use a protected plan's last reading until a new one arrives.
      const reserve = cachedRoutingSettings().reserve;
      setCarriedMeters(Object.fromEntries(
        Object.entries(previous?.meters ?? {}).filter(([harness]) => harness in reserve),
      ));
    })
    .catch(() => undefined)
    .finally(() => {
      if (stopped) return;
      loaded = true;
      schedule();
      refresh();
    });
  // Heartbeat: the engine drops a snapshot older than an hour.
  const heartbeat = setInterval(() => {
    schedule();
    refresh();
  }, HEARTBEAT_MS);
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
  recordSnapshotSave();
  lastBody = "";
  lastSavedAt = 0;
  saving = false;
  dirty = false;
  previous = null;
  startedAt = 0;
  loaded = true;
  setCarriedMeters({});
}

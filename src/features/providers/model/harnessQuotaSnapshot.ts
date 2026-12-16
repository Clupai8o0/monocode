/**
 * Slot 11c: who is out of quota, as plain data the engine can read.
 *
 * Pure (no React, Tauri or DOM): the window writes a snapshot to
 * `harness-quota.json` beside the Operator policy, and the engine's role picks
 * read it, so a background run skips a harness (or an Antigravity pool) that is
 * out, just like the window does.
 */

export type QuotaPool = {
  group: string;
  usedPercent: number;
  resetsAt: number | null;
  /** When this reading was taken; older than an hour says nothing. */
  updatedAt?: number;
};

export type HarnessQuotaSnapshot = {
  v: 1;
  savedAt: number;
  /** Harnesses out as a whole (Claude, Codex, Cursor): reset time or null. */
  until: Record<string, number | null>;
  /** Harnesses with pools (Antigravity, Grok, OpenCode): judged per model. */
  pools: Record<string, QuotaPool[]>;
  /** The same as `until`, judged for a Panoptic folder (its meter-only Codex seat counts there). */
  panopticUntil?: Record<string, number | null>;
  /** When each `until` reading was last refreshed; older than an hour says nothing. */
  untilAt?: Record<string, number>;
  /** The same for `panopticUntil`. */
  panopticUntilAt?: Record<string, number>;
};

/** Only Panoptic projects directly under the user's Documents/projects/upwork. */
export function inPanopticFolder(cwd: string | undefined): boolean {
  return !!cwd && !cwd.split("/").includes("..") &&
    /^\/(?:Users|home)\/[^/]+\/Documents\/projects\/upwork\/panoptic(?:$|[-_./])/i.test(cwd);
}

/** A snapshot older than this says nothing (the window is gone or asleep). */
export const QUOTA_SNAPSHOT_MAX_AGE_MS = 60 * 60_000;

/** Antigravity bills Claude and GPT models from one pool, Gemini from another. */
export function poolGroupForModel(harness: string, nativeModel?: string): string | undefined {
  if (harness !== "antigravity" || !nativeModel) return undefined;
  const id = nativeModel.replace(/^antigravity:/, "").toLowerCase();
  return id.startsWith("claude") || id.startsWith("gpt") ? "Claude and GPT" : "Gemini";
}

/**
 * When the pools that serve `nativeModel` are out: the time they are all back
 * (null when unknown); undefined while there is room or no data. With no
 * model, the harness is out only when every group is out.
 */
export function poolsQuotaUntil(
  harness: string,
  pools: readonly QuotaPool[],
  now: number,
  nativeModel?: string,
): number | null | undefined {
  if (!pools.length) return undefined;
  // OpenRouter credits only fund OpenCode's openrouter/ models.
  if (harness === "opencode" && nativeModel && !nativeModel.replace(/^opencode:/, "").startsWith("openrouter/"))
    return undefined;
  const wanted = poolGroupForModel(harness, nativeModel);
  const groups = new Map<string, QuotaPool[]>();
  for (const pool of pools) {
    if (wanted && pool.group !== wanted) continue;
    const list = groups.get(pool.group) ?? [];
    list.push(pool);
    groups.set(pool.group, list);
  }
  if (!groups.size) return undefined;
  // Each group is back when all its exhausted pools are back (the latest
  // reset, null when one is unknown); the harness is back with the first group.
  let first: number | null | undefined;
  for (const list of groups.values()) {
    const out = list.filter((pool) => pool.usedPercent >= 100);
    if (!out.length) return undefined;
    // A pool whose reset already passed is back.
    if (out.every((pool) => pool.resetsAt != null && pool.resetsAt <= now)) return undefined;
    let back: number | null = 0;
    for (const pool of out) {
      if (pool.resetsAt == null) {
        back = null;
      } else if (back !== null && pool.resetsAt > back) {
        back = pool.resetsAt;
      }
    }
    if (back !== null && (first === undefined || first === null || back < first)) first = back;
    else if (first === undefined) first = back;
  }
  return first ?? null;
}

function cleanPools(raw: unknown): Record<string, QuotaPool[]> {
  const out: Record<string, QuotaPool[]> = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return out;
  for (const [harness, list] of Object.entries(raw)) {
    if (!Array.isArray(list)) continue;
    const pools: QuotaPool[] = [];
    for (const item of list) {
      if (!item || typeof item !== "object") continue;
      const { group, usedPercent, resetsAt, updatedAt } = item as Record<string, unknown>;
      if (typeof group !== "string" || typeof usedPercent !== "number" || !Number.isFinite(usedPercent)) continue;
      if (resetsAt !== null && !(typeof resetsAt === "number" && Number.isFinite(resetsAt))) continue;
      pools.push({
        group,
        usedPercent,
        resetsAt,
        ...(typeof updatedAt === "number" && Number.isFinite(updatedAt) ? { updatedAt } : {}),
      });
    }
    if (pools.length) out[harness] = pools;
  }
  return out;
}

export function parseQuotaSnapshot(text: string | null | undefined): HarnessQuotaSnapshot | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<HarnessQuotaSnapshot>;
    if (value?.v !== 1 || typeof value.savedAt !== "number") return null;
    return {
      v: 1,
      savedAt: value.savedAt,
      until: value.until && typeof value.until === "object" ? value.until : {},
      pools: cleanPools(value.pools),
      ...(value.panopticUntilAt && typeof value.panopticUntilAt === "object"
        ? { panopticUntilAt: value.panopticUntilAt }
        : {}),
      ...(value.untilAt && typeof value.untilAt === "object" ? { untilAt: value.untilAt } : {}),
      ...(value.panopticUntil && typeof value.panopticUntil === "object"
        ? { panopticUntil: value.panopticUntil }
        : {}),
    };
  } catch {
    return null;
  }
}

/** The engine's quota answer for one role row, from the window's snapshot. */
export function snapshotQuotaUntil(
  snapshot: HarnessQuotaSnapshot | null,
  harness: string,
  model: string | undefined,
  now: number,
  cwd?: string,
): number | null | undefined {
  if (!snapshot || now - snapshot.savedAt > QUOTA_SNAPSHOT_MAX_AGE_MS) return undefined;
  // Each reading ages on its own, not with the snapshot's heartbeat.
  const pools = snapshot.pools[harness]?.filter(
    (pool) => now - (pool.updatedAt ?? snapshot.savedAt) <= QUOTA_SNAPSHOT_MAX_AGE_MS,
  );
  if (pools?.length) return poolsQuotaUntil(harness, pools, now, model);
  const panoptic = inPanopticFolder(cwd) && !!snapshot.panopticUntil;
  const table = panoptic ? snapshot.panopticUntil! : snapshot.until;
  if (!(harness in table)) return undefined;
  // Snapshots written before panopticUntilAt existed only carry untilAt.
  const at = (panoptic ? (snapshot.panopticUntilAt ?? snapshot.untilAt) : snapshot.untilAt)?.[harness];
  if (typeof at === "number" && now - at > QUOTA_SNAPSHOT_MAX_AGE_MS) return undefined;
  const until = table[harness];
  if (until != null && until <= now) return undefined;
  return until ?? null;
}

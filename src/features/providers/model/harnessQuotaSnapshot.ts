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
};

/** True when `cwd` is inside a Panoptic folder; the same rule as autoAccount's panopticFolder. */
export function inPanopticFolder(cwd: string | undefined): boolean {
  return !!cwd && cwd.split(/[\\/]+/).some((part) => /^panoptic($|[-_.])/i.test(part));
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

export function parseQuotaSnapshot(text: string | null | undefined): HarnessQuotaSnapshot | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<HarnessQuotaSnapshot>;
    if (value?.v !== 1 || typeof value.savedAt !== "number") return null;
    return {
      v: 1,
      savedAt: value.savedAt,
      until: value.until && typeof value.until === "object" ? value.until : {},
      pools: value.pools && typeof value.pools === "object" ? value.pools : {},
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
  const pools = snapshot.pools[harness];
  if (pools?.length) return poolsQuotaUntil(harness, pools, now, model);
  const table = inPanopticFolder(cwd) && snapshot.panopticUntil ? snapshot.panopticUntil : snapshot.until;
  if (!(harness in table)) return undefined;
  const until = table[harness];
  if (until != null && until <= now) return undefined;
  return until ?? null;
}

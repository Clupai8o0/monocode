/**
 * Slot 11c: who is out of quota, as plain data the engine can read.
 *
 * Pure (no React, Tauri or DOM): the window writes a snapshot to
 * `harness-quota.json` beside the Operator policy, and the engine's role picks
 * read it, so a background run skips a harness (or an Antigravity pool) that is
 * out, just like the window does.
 */

import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import { publicAccountLabel, type HealthIssue } from "../../accountHealth/model/accountHealth";
import { pickAccount } from "./accountPick";
import {
  DEFAULT_ROUTING, MAX_CLOCK_SKEW_MS, METER_MAX_AGE_MS, freshReading, harnessState, meterCandidate, parseRoutingSettings,
  renewedSince,
  type HarnessState, type MeterReading, type RoutingSettings,
} from "../../orchestration/model/routingPolicy";

/** Only the file needs to remember why a login was unavailable at write time. */
type SnapshotMeter = MeterReading & {
  panopticOnly?: boolean;
  headroomUntil?: number;
};
export type HarnessMeters = Partial<Record<HarnessId, SnapshotMeter[]>>;
type AutoSettings = Partial<Record<"claude" | "codex", boolean>>;
export type RoutingAccounts = {
  inherited?: Partial<Record<HarnessId, string>>;
  pinned?: string;
};

export type QuotaPool = {
  group: string;
  usedPercent: number;
  resetsAt: number | null;
  /** When measured. A known quota reset can outlast the reading. */
  updatedAt?: number;
};

export type SnapshotHealth = Pick<HealthIssue,
  "id" | "kind" | "severity" | "harness" | "accountId" | "title" | "until"
> & { muted?: true };

export type SnapshotSignIn = {
  harness: HarnessId;
  accountId: string;
  signIn: "in" | "out" | "unknown";
  signInEndsAt?: number;
};

/** Duplicate ids include the email inside the window only. */
function publicId(id: string): string {
  if (!id.startsWith("setup:duplicate:")) return id;
  const start = id.indexOf(":", "setup:duplicate:".length) + 1;
  let hash = 2166136261;
  for (let i = start; i < id.length; i++) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return id.slice(0, start) + (hash >>> 0).toString(36);
}

export function snapshotHealth(rows: readonly (HealthIssue & { muted: boolean })[]): SnapshotHealth[] {
  return rows.map((row) => healthRow({ ...row, id: publicId(row.id), title: publicAccountLabel(row.title) }));
}

function healthRow({ id, kind, severity, harness, accountId, title, until, muted }: Omit<SnapshotHealth, "muted"> & { muted?: boolean }): SnapshotHealth {
  return {
    id, kind, severity, title,
    ...(harness ? { harness } : {}),
    ...(accountId ? { accountId } : {}),
    ...(until != null ? { until } : {}),
    ...(muted ? { muted: true } : {}),
  };
}

export type HarnessQuotaSnapshot = {
  v: 1;
  savedAt: number;
  health?: SnapshotHealth[];
  /** The engine also needs the status of accounts with no issue. */
  signIns?: SnapshotSignIn[];
  /** Harnesses out as a whole (Claude, Codex, Cursor): reset time or null. */
  until: Record<string, number | null>;
  /** Harnesses with pools (Antigravity, Grok, OpenCode): judged per model. */
  pools: Record<string, QuotaPool[]>;
  /** The same as `until`, judged for a Panoptic folder (its meter-only Codex seat counts there). */
  panopticUntil?: Record<string, number | null>;
  /** When each `until` reading was last refreshed. */
  untilAt?: Record<string, number>;
  /** The same for `panopticUntil`. */
  panopticUntilAt?: Record<string, number>;
  meters?: HarnessMeters;
  routing?: RoutingSettings;
  auto?: AutoSettings;
};

/** The client's meter-only seat is usable only inside its project. */
export function meterOnlyAccount(provider: string, account: { id: string; label?: string }): boolean {
  if (provider !== "codex") return false;
  const norm = (text: string) => text.toLowerCase().replace(/[\s_]+/g, "-");
  return account.id.startsWith("meter-") ||
    /^codex-?3$/.test(norm(account.id)) || /^codex-?3$/.test(norm(account.label ?? ""));
}

/** Only Panoptic projects directly under the user's Documents/projects/upwork. */
export function inPanopticFolder(cwd: string | undefined): boolean {
  return !!cwd && !cwd.split("/").includes("..") &&
    /^\/(?:Users|home)\/[^/]+\/Documents\/projects\/upwork\/panoptic(?:$|[-_./])/i.test(cwd);
}

/** A snapshot older than this says nothing (the window is gone or asleep). */
export const QUOTA_SNAPSHOT_MAX_AGE_MS = METER_MAX_AGE_MS;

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
  measuredAt = now,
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
        // An expired undated limit cannot hide a sibling's known reset.
        if (!freshReading(pool.updatedAt ?? measuredAt, now) && out.some((p) => p.resetsAt != null && p.resetsAt > now))
          continue;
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

/** Milliseconds in the range representable by a JS Date. */
function timestamp(value: unknown): value is number {
  return typeof value === "number" && Math.abs(value) <= 8.64e15;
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
      if (resetsAt !== null && !timestamp(resetsAt)) continue;
      if (updatedAt !== undefined && !timestamp(updatedAt)) continue;
      pools.push({
        group,
        usedPercent,
        resetsAt,
        ...(updatedAt !== undefined ? { updatedAt } : {}),
      });
    }
    if (pools.length) out[harness] = pools;
  }
  return out;
}

function cleanMeters(raw: unknown): HarnessMeters {
  const meters: HarnessMeters = {};
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return meters;
  for (const harness of HARNESSES) {
    const items = (raw as Record<string, unknown>)[harness];
    if (!Array.isArray(items)) continue;
    const valid: SnapshotMeter[] = [];
    for (const item of items) {
      if (!item || typeof item.id !== "string" || !item.id || !timestamp(item.updatedAt)) continue;
      const { id, label, plan, updatedAt, blocked, usedPercent, headroom, windowMinutes, resetsAt } = item;
      if (resetsAt !== null && !timestamp(resetsAt)) continue;
      if (![usedPercent, headroom, windowMinutes].every((n) => n === null || Number.isFinite(n))) continue;
      if (blocked !== undefined && typeof blocked !== "boolean") continue;
      valid.push({
        id, updatedAt, usedPercent, headroom, windowMinutes, resetsAt,
        ...(typeof label === "string" ? { label } : {}),
        ...(plan === null || typeof plan === "string" ? { plan } : {}),
        ...(blocked !== undefined ? { blocked } : {}),
        ...(item.panopticOnly === true ? { panopticOnly: true } : {}),
        ...(timestamp(item.headroomUntil) ? { headroomUntil: item.headroomUntil } : {}),
      });
    }
    if (valid.length) meters[harness] = valid;
  }
  return meters;
}

function cleanHealth(rows: SnapshotHealth[]): SnapshotHealth[] {
  return rows.flatMap((row) => {
    if (!row || typeof row.id !== "string" || !row.id || row.id.includes("@") ||
        !["signedOut", "expiring", "setup"].includes(row.kind) || ![1, 2].includes(row.severity) ||
        typeof row.title !== "string" || !row.title ||
        (row.harness !== undefined && !HARNESSES.includes(row.harness)) ||
        (row.accountId !== undefined && typeof row.accountId !== "string") ||
        (row.until !== undefined && !timestamp(row.until)) ||
        (row.muted !== undefined && row.muted !== true)) return [];
    return [healthRow(row)];
  });
}

function cleanSignIns(rows: SnapshotSignIn[]): SnapshotSignIn[] {
  return rows.flatMap((row) => {
    if (!row || !HARNESSES.includes(row.harness) || typeof row.accountId !== "string" ||
        !["in", "out", "unknown"].includes(row.signIn) ||
        (row.signInEndsAt !== undefined && !timestamp(row.signInEndsAt))) return [];
    const { harness, accountId, signIn, signInEndsAt } = row;
    return [{ harness, accountId, signIn, signInEndsAt }];
  });
}

export function parseQuotaSnapshot(text: string | null | undefined): HarnessQuotaSnapshot | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as Partial<HarnessQuotaSnapshot>;
    if (value?.v !== 1 || !timestamp(value.savedAt)) return null;
    const auto: AutoSettings = {};
    for (const h of ["claude", "codex"] as const) {
      if (typeof value.auto?.[h] === "boolean") auto[h] = value.auto[h];
    }
    return {
      v: 1,
      savedAt: value.savedAt,
      ...(Array.isArray(value.health) ? { health: cleanHealth(value.health) } : {}),
      ...(Array.isArray(value.signIns) ? { signIns: cleanSignIns(value.signIns) } : {}),
      until: value.until && typeof value.until === "object" ? value.until : {},
      pools: cleanPools(value.pools),
      ...(value.meters !== undefined ? { meters: cleanMeters(value.meters) } : {}),
      ...(value.routing !== undefined ? { routing: parseRoutingSettings(value.routing) } : {}),
      ...(value.auto !== undefined ? { auto } : {}),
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

/** Resolve only the pools that pay for this model. One lookup per group per pick. */
export function routingFromMeters(
  meters: HarnessMeters, settings: RoutingSettings, now: number, auto: AutoSettings = {}, accounts: RoutingAccounts = {},
) {
  const cache = new Map<string, HarnessState>();
  const stateOf = (harness: HarnessId, model?: string) => {
    const group = poolGroupForModel(harness, model);
    const unrelated = harness === "opencode" && model && !model.replace(/^opencode:/, "").startsWith("openrouter/");
    const key = unrelated ? "opencode:other" : `${harness}:${group ?? ""}`;
    const cached = cache.get(key);
    if (cached) return cached;
    const list = unrelated ? [] : meters[harness] ?? [];
    const readings = group ? list.filter((m) => m.id === group) : list;
    const keep = settings.reserve[harness]?.keep;
    let fixed: string | undefined;
    let autoPick: string | undefined;
    if (harness === "claude" || harness === "codex") {
      fixed = accounts.pinned ?? (auto[harness] ? undefined : accounts.inherited?.[harness] ?? "default");
      // A short window can put a burning plan below Auto's headroom floor.
      if (!fixed && readings.length > 1 && keep === undefined && settings.burn.enabled) {
        const candidates = readings.map((m) => meterCandidate(m, keep, settings, now));
        if (candidates.some((c) => c.burnUntil)) {
          autoPick = pickAccount({ provider: harness, candidates, role: "worker", now })?.id;
        }
      }
    }
    const state = harnessState(readings, keep, settings, now, { fixed, autoPick });
    cache.set(key, state);
    return state;
  };
  return { settings, stateOf, now, meters, auto };
}

export type MeterRouting = ReturnType<typeof routingFromMeters> & Pick<HarnessQuotaSnapshot, "health" | "signIns">;

export function poolHeadroom(pools: readonly QuotaPool[], now: number, measuredAt?: number): number {
  return Math.min(...pools.map((pool) => {
    const at = pool.updatedAt ?? measuredAt;
    // A reset that was already behind the reading (or a junk 0) renews nothing.
    const back = pool.resetsAt != null && pool.resetsAt <= now && (at == null || pool.resetsAt > at);
    return back ? 100 : 100 - pool.usedPercent;
  }));
}

/** A partial weekly window cannot tell us when an exhausted session reopens. */
export function headroomReset(m: SnapshotMeter) {
  return m.headroomUntil ?? (m.usedPercent === 100 ? m.resetsAt : null);
}

export function snapshotRouting(
  snapshot: HarnessQuotaSnapshot | null, now: number, cwd?: string, policy = DEFAULT_ROUTING,
  accounts?: RoutingAccounts,
): MeterRouting {
  if (!snapshot || snapshot.savedAt > now + MAX_CLOCK_SKEW_MS) return routingFromMeters({}, policy, now);
  if (!freshReading(snapshot.savedAt, now)) {
    // An old snapshot says nothing, except that a protected plan already past its share stays held back
    // until its reset (meterState decides). Only those harnesses' readings are passed on.
    const held: HarnessMeters = {};
    for (const h of HARNESSES) {
      const rows = snapshot.meters?.[h];
      if (rows && policy.reserve[h]) held[h] = rows;
    }
    return routingFromMeters(held, policy, now);
  }
  const meters = { ...snapshot.meters };
  const panoptic = inPanopticFolder(cwd);
  const until = panoptic ? snapshot.panopticUntil ?? snapshot.until : snapshot.until;
  for (const h of ["claude", "codex"] as const) {
    const rows = meters[h];
    if (!rows) continue;
    meters[h] = rows.map((m) => {
      const reading = { ...m };
      if (meterOnlyAccount(h, m)) {
        if (!panoptic) reading.blocked = true;
        else if (m.panopticOnly) delete reading.blocked;
      }
      // A short window can reopen between writes, independently for each login.
      const reset = headroomReset(m) ?? (rows.length === 1 ? until[h] : null);
      if (m.headroom === 0 && renewedSince(reset, m.updatedAt, now)) {
        reading.headroom = renewedSince(m.resetsAt, m.updatedAt, now) ? 100 :
          m.usedPercent == null ? null : 100 - m.usedPercent;
      }
      return reading;
    });
  }
  for (const h of ["antigravity", "grok", "opencode"] as const) {
    const rows = meters[h];
    if (!rows || !snapshot.pools[h]) continue;
    meters[h] = rows.map((m) => {
      const group = snapshot.pools[h].filter((p) => p.group === m.id);
      return group.length ? { ...m, headroom: poolHeadroom(group, now) } : m;
    });
  }
  return {
    ...routingFromMeters(meters, policy, now, snapshot.auto, accounts),
    health: snapshot.health, signIns: snapshot.signIns,
  };
}

/** Only an undated quota block expires with the reading. */
export function staleQuota(meters: HarnessMeters, harness: HarnessId, now: number) {
  return meters[harness]?.some((m) =>
    !m.blocked && m.updatedAt > 0 && !freshReading(m.updatedAt, now),
  );
}

/** Preserve the other groups alongside a timed block so it stays model-specific. */
export function quotaPools(pools: QuotaPool[], now: number, savedAt: number) {
  const valid = pools.filter((p) => (p.updatedAt ?? savedAt) <= now + MAX_CLOCK_SKEW_MS);
  return valid.some((p) => freshReading(p.updatedAt ?? savedAt, now) ||
    (p.usedPercent >= 100 && p.resetsAt != null && p.resetsAt > now)) ? valid : [];
}

/** The engine's quota answer for one role row, from the window's snapshot. */
export function snapshotQuotaUntil(
  snapshot: HarnessQuotaSnapshot | null,
  harness: string,
  model: string | undefined,
  now: number,
  cwd?: string,
): number | null | undefined {
  if (!snapshot || !freshReading(snapshot.savedAt, now)) return undefined;
  // Each reading ages on its own, not with the snapshot's heartbeat.
  const pools = snapshot.pools[harness];
  if (pools?.length) {
    const valid = quotaPools(pools, now, snapshot.savedAt);
    const until = poolsQuotaUntil(harness, valid, now, model);
    if (until === null && !valid.some((p) => freshReading(p.updatedAt ?? snapshot.savedAt, now))) return undefined;
    return until;
  }
  const panoptic = inPanopticFolder(cwd) && !!snapshot.panopticUntil;
  const table = panoptic ? snapshot.panopticUntil! : snapshot.until;
  if (!(harness in table)) return undefined;
  // Snapshots written before panopticUntilAt existed only carry untilAt.
  const at = (panoptic ? (snapshot.panopticUntilAt ?? snapshot.untilAt) : snapshot.untilAt)?.[harness];
  const until = table[harness];
  if (at != null && (!timestamp(at) || at > now + MAX_CLOCK_SKEW_MS || (until == null && !freshReading(at, now)))) return undefined;
  if (until != null && (!timestamp(until) || until <= now)) return undefined;
  return until ?? null;
}

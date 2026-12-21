/**
 * Slot 6: plan-aware Auto account picking.
 *
 * A lead (a chat the user starts) takes the best plan that still has room, so
 * the top plan does the hard thinking. A worker (a session another session
 * starts, or a handoff that must save the top plan) takes the lowest plan with
 * room, so the top plan is kept for leads. Pure: callers pass usage and plans.
 */
import type { ProviderAccountProvider } from "./providerAccounts";

export type AccountRole = "lead" | "worker";

/** One account as the picker sees it. */
export type PickCandidate = {
  id: string;
  /** The account's own label, e.g. "Default account", "cx". */
  label: string;
  /** Plan text from the account identity: "Ultra", "Max 20x", "Pro", "Pro Lite", "Plus", "Free", "Team" ... */
  plan?: string | null;
  /** Percent left of the tightest usage window (0-100); null when unknown. */
  headroom: number | null;
  /** Never pick (client wall, paused route, meter-only account). */
  blocked?: boolean;
  burnUntil?: number;
  /** Long-window room can differ from the tightest window. */
  burnLeft?: number;
};

export type AccountPick = {
  id: string;
  /** Short chip text: "Ultra · lead", "Pro · worker", "Pro · Ultra at 8%". */
  chip: string;
  /** One plain sentence for the tooltip, e.g. "Auto picked Pro: Ultra has 8% left." */
  reason: string;
};

/** A lead leaves the top plan once it has this much or less left (percent). */
export const DEFAULT_LEAD_FLOOR = 15;

export function resetText(at: number, now: number): string {
  const ms = at - now;
  return ms < 3_600_000
    ? `resets in ${Math.max(1, Math.ceil(ms / 60_000))}m`
    : `resets in ${Math.ceil(ms / 3_600_000)}h`;
}

/**
 * Rank of a plan, 1 = best. Case-insensitive; extra spaces, "_" and "-" ignored
 * ("max_20x", "Max 20x" and "max-20x" match).
 *
 * Claude: Ultra 1, Max 20x 2, Max 5x 3, Max (no tier) 4, Team 5, Enterprise 5, Pro 6, Free 9.
 * Codex:  Pro 1, Pro Lite 2, Plus 3, Team 4, Business 4, Enterprise 4, Free 9.
 * Devin and anything unknown or missing: 7 (after known paid plans, before Free).
 */
export function planRank(
  provider: ProviderAccountProvider,
  plan: string | null | undefined,
): number {
  const key = (plan ?? "").toLowerCase().replace(/[\s_-]+/g, "");
  const table: Record<string, number> | undefined =
    provider === "claude"
      ? {
          ultra: 1,
          max20x: 2,
          max5x: 3,
          max: 4,
          team: 5,
          enterprise: 5,
          pro: 6,
          free: 9,
        }
      : provider === "codex"
        ? {
            pro: 1,
            prolite: 2,
            plus: 3,
            team: 4,
            business: 4,
            enterprise: 4,
            free: 9,
          }
        : undefined;
  return table?.[key] ?? 7;
}

/**
 * Display name for chips: the plan trimmed and title-cased per word, keeping
 * tier suffixes lower-case ("max 20x" -> "Max 20x", "pro lite" -> "Pro Lite",
 * "ULTRA" -> "Ultra"). Null for missing or blank input.
 */
export function planShortName(plan: string | null | undefined): string | null {
  const words = (plan ?? "")
    .trim()
    .split(/[\s_]+/)
    .filter(Boolean);
  if (words.length === 0) return null;
  return words
    .map((w) =>
      /^\d/.test(w)
        ? w.toLowerCase()
        : w.charAt(0).toUpperCase() + w.slice(1).toLowerCase(),
    )
    .join(" ");
}

/**
 * Pick the account for a new session, or null when nothing can be picked.
 *
 * Eligible: not `blocked` and not in `exclude`. Groups, tried in order:
 *   1. room:    headroom known and > floor
 *   2. unknown: headroom null
 *   3. low:     headroom known and <= floor
 * Room first uses plans resetting soon, earliest first. Then, as for unknown:
 *   - lead: best rank first (lowest planRank), then more headroom, then input order.
 *   - worker: worst rank first (highest planRank), then more headroom, then input order.
 * Within the low group (both roles): most headroom first, then best rank, then input order.
 * An account at 0% headroom is still pickable only when every eligible account is in the low group
 * and it has the most headroom (callers decide whether to start on it).
 *
 * Chip and reason (name = planShortName(plan) ?? label):
 *   - The "ideal" account is the eligible one ranked first for the role when headroom is ignored
 *     (lead: best rank; worker: worst rank; ties by input order).
 *   - Picked == ideal: chip `${name} · ${role}`, reason `Auto picked ${name} as the ${role}.`
 *   - Picked != ideal and ideal headroom known: chip `${name} · ${idealName} at ${h}%`
 *     (h rounded to a whole number), reason `Auto picked ${name}: ${idealName} has ${h}% left.`
 *   - Picked != ideal and ideal headroom unknown: chip `${name} · ${idealName} usage unknown`,
 *     reason `Auto picked ${name}: ${idealName} usage is unknown.`
 */
export function pickAccount(input: {
  provider: ProviderAccountProvider;
  candidates: PickCandidate[];
  role: AccountRole;
  now?: number;
  /** Default DEFAULT_LEAD_FLOOR. */
  floor?: number;
  /** Account ids never to pick, e.g. the account that just hit its limit. */
  exclude?: string[];
}): AccountPick | null {
  const { provider, role } = input;
  const now = input.now ?? Date.now();
  const reset = (c: PickCandidate) => c.burnUntil && c.burnUntil > now ? c.burnUntil : Infinity;
  const floor = input.floor ?? DEFAULT_LEAD_FLOOR;
  const skip = new Set(input.exclude ?? []);
  const eligible = input.candidates
    .map((c, order) => ({ c, order, rank: planRank(provider, c.plan) }))
    .filter((e) => !e.c.blocked && !skip.has(e.c.id));
  if (eligible.length === 0) return null;
  const group = (h: number | null) => (h === null ? 1 : h > floor ? 0 : 2);
  const sign = role === "lead" ? 1 : -1;
  const ideal = [...eligible].sort(
    (a, b) => sign * (a.rank - b.rank) || a.order - b.order,
  )[0];
  const picked = [...eligible].sort((a, b) => {
    const g = group(a.c.headroom) - group(b.c.headroom);
    if (g) return g;
    if (group(a.c.headroom) === 0 && reset(a.c) !== reset(b.c)) {
      return reset(a.c) - reset(b.c);
    }
    const ha = a.c.headroom ?? 0;
    const hb = b.c.headroom ?? 0;
    if (group(a.c.headroom) === 2) {
      return hb - ha || a.rank - b.rank || a.order - b.order;
    }
    return sign * (a.rank - b.rank) || hb - ha || a.order - b.order;
  })[0];
  const nameOf = (c: PickCandidate) => planShortName(c.plan) ?? c.label;
  const name = nameOf(picked.c);
  if (group(picked.c.headroom) === 0 && reset(picked.c) !== Infinity) {
    const when = resetText(reset(picked.c), now);
    const left = Math.round(picked.c.burnLeft ?? picked.c.headroom!);
    return {
      id: picked.c.id,
      chip: `${name} · ${when}`,
      reason: `Auto picked ${name}: ${left}% left and it ${when}.`,
    };
  }
  if (picked === ideal) {
    return {
      id: picked.c.id,
      chip: `${name} · ${role}`,
      reason: `Auto picked ${name} as the ${role}.`,
    };
  }
  const idealName = nameOf(ideal.c);
  const h = ideal.c.headroom;
  if (h === null) {
    return {
      id: picked.c.id,
      chip: `${name} · ${idealName} usage unknown`,
      reason: `Auto picked ${name}: ${idealName} usage is unknown.`,
    };
  }
  const pct = Math.round(h);
  return {
    id: picked.c.id,
    chip: `${name} · ${idealName} at ${pct}%`,
    reason: `Auto picked ${name}: ${idealName} has ${pct}% left.`,
  };
}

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
  void provider;
  void plan;
  throw new Error("not built");
}

/**
 * Display name for chips: the plan trimmed and title-cased per word, keeping
 * tier suffixes lower-case ("max 20x" -> "Max 20x", "pro lite" -> "Pro Lite",
 * "ULTRA" -> "Ultra"). Null for missing or blank input.
 */
export function planShortName(plan: string | null | undefined): string | null {
  void plan;
  throw new Error("not built");
}

/**
 * Pick the account for a new session, or null when nothing can be picked.
 *
 * Eligible: not `blocked` and not in `exclude`. Groups, tried in order:
 *   1. room:    headroom known and > floor
 *   2. unknown: headroom null
 *   3. low:     headroom known and <= floor
 * Within room and unknown groups:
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
  /** Default DEFAULT_LEAD_FLOOR. */
  floor?: number;
  /** Account ids never to pick, e.g. the account that just hit its limit. */
  exclude?: string[];
}): AccountPick | null {
  void input;
  throw new Error("not built");
}

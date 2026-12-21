/**
 * Contribution totals and calendar days for a Mono's overview.
 */
import type { Block } from "../../sessions/model/session";

export type ContributionKind = "commit" | "review" | "opened" | "merged";

export type Contribution = {
  sessionId: string;
  kind: ContributionKind;
  /** A commit id, a pull request, or a review of one. */
  reference: string;
  at: number;
  additions: number;
  deletions: number;
};

export type MonoContributions = {
  contributions: Contribution[];
  sessions: { id: string; updatedAt: number }[];
};

export type ContributionDay = {
  /** Local date, as YYYY-MM-DD. */
  date: string;
  commits: number;
  reviews: number;
  opened: number;
  merged: number;
  turns: number;
  additions: number;
  deletions: number;
};

/** Weeks the calendar can show; a narrow panel keeps the latest. */
export const CALENDAR_WEEKS = 26;

function pad(value: number): string {
  return String(value).padStart(2, "0");
}

export function dayKey(at: Date | number): string {
  const date = new Date(at);
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** Midnight on the Sunday that opens the calendar's first week. */
export function firstDay(now: number): Date {
  const today = new Date(now);
  return new Date(
    today.getFullYear(),
    today.getMonth(),
    today.getDate() - today.getDay() - (CALENDAR_WEEKS - 1) * 7,
  );
}

/** Every local day from the calendar's first Sunday through today. */
export function daysFrom(
  items: readonly Contribution[],
  now: number,
  turnTimes?: readonly number[],
): ContributionDay[] {
  const start = firstDay(now);
  const today = dayKey(now);
  const days: ContributionDay[] = [];
  const byDate = new Map<string, ContributionDay>();
  const maxDays = CALENDAR_WEEKS * 7 + 7;
  for (let offset = 0; offset <= maxDays; offset += 1) {
    // Built from calendar fields, so a daylight-saving day is still one day.
    const date = dayKey(
      new Date(start.getFullYear(), start.getMonth(), start.getDate() + offset),
    );
    const day: ContributionDay = {
      date,
      commits: 0,
      reviews: 0,
      opened: 0,
      merged: 0,
      turns: 0,
      additions: 0,
      deletions: 0,
    };
    days.push(day);
    byDate.set(date, day);
    if (date === today) break;
  }
  for (const item of items) {
    const day = byDate.get(dayKey(item.at));
    if (!day) continue;
    switch (item.kind) {
      case "commit":
        day.commits += 1;
        day.additions += item.additions;
        day.deletions += item.deletions;
        break;
      case "review":
        day.reviews += 1;
        break;
      case "opened":
        day.opened += 1;
        break;
      case "merged":
        day.merged += 1;
        break;
    }
  }
  if (turnTimes) {
    for (const at of turnTimes) {
      if (!Number.isFinite(at)) continue;
      const day = byDate.get(dayKey(at));
      if (day) day.turns += 1;
    }
  }
  return days;
}

/** Commits, reviews, pull requests opened or merged, and Mono turns count once. */
export function dayCount(day: ContributionDay): number {
  return day.commits + day.reviews + day.opened + day.merged + day.turns;
}

/**
 * Calendar intensity: 0 for an empty day, 1 to 4 by quartile of the Mono's own
 * active days, so a quiet Mono still shows contrast.
 */
export function dayLevels(days: readonly ContributionDay[]): number[] {
  const active = days
    .map(dayCount)
    .filter((count) => count > 0)
    .sort((a, b) => a - b);
  const at = (quartile: number) =>
    active[Math.min(Math.floor(active.length * quartile), active.length - 1)] ??
    0;
  const cuts = [at(0.25), at(0.5), at(0.75)];
  return days.map((day) => {
    const count = dayCount(day);
    if (count === 0) return 0;
    return 1 + cuts.filter((cut) => count > cut).length;
  });
}

/** Consecutive days with a contribution, ending today or yesterday. */
export function streak(days: readonly ContributionDay[]): number {
  let index = days.length - 1;
  // Today still counts as open until it ends.
  if (index >= 0 && dayCount(days[index]) === 0) index -= 1;
  let length = 0;
  while (index >= 0 && dayCount(days[index]) > 0) {
    length += 1;
    index -= 1;
  }
  return length;
}

/** Whole weeks that fit a width, always at least one. */
export function weeksThatFit(
  width: number,
  pitch: number,
  square: number,
  total: number,
): number {
  const fit = Math.floor((width + pitch - square) / pitch);
  return Math.max(1, Math.min(total, fit));
}

/** Timestamps of user turns in a Mono's own chat. */
export function monoTurnTimes(blocks: readonly Block[]): number[] {
  const times: number[] = [];
  for (const block of blocks) {
    if (block.role !== "user" || block.draft || block.internal) continue;
    const at = block.startedAt ?? block.sentAt;
    if (typeof at === "number" && Number.isFinite(at)) {
      times.push(at);
    }
  }
  return times;
}

const WORKER_KEY = "monocode:mono-worker-ids";
const MAX_WORKERS = 2000;

/**
 * Every worker a Mono has started, remembered as its chat pages load, so the
 * calendar keeps counting workers whose turns are no longer on the loaded page.
 * Returns the full remembered list, newest last.
 */
export function rememberMonoWorkers(
  monoId: string,
  sessionIds: readonly string[],
  { merging = false } = {},
): string[] {
  let all: Record<string, string[]> = {};
  try {
    const parsed: unknown = JSON.parse(
      localStorage.getItem(WORKER_KEY) ?? "{}",
    );
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      all = parsed as Record<string, string[]>;
    }
  } catch (error) {
    if (merging) throw error;
    all = {};
  }
  const known = Array.isArray(all[monoId])
    ? all[monoId].filter((id) => typeof id === "string")
    : [];
  const added = sessionIds.filter((id) => !known.includes(id));
  if (added.length === 0) return known;
  const combined = [...known, ...added];
  const next = merging ? combined : combined.slice(-Math.max(MAX_WORKERS, known.length));
  all[monoId] = next;
  try {
    localStorage.setItem(WORKER_KEY, JSON.stringify(all));
  } catch (error) {
    if (merging) throw error;
    // Storage full or blocked: the loaded page still counts.
  }
  return next;
}

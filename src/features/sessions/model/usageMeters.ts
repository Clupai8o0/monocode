import type { AgentJob, SessionUsageTotals, TurnMetrics } from "./session";

/**
 * Share of the session's prompt tokens served from the cache, as a whole
 * percent: `cacheRead / (input + cacheRead + cacheWrite)`. Null when no prompt
 * tokens were counted yet, since 0% would claim a miss that never happened.
 */
export function sessionCacheHitPercent(
  totals: Pick<
    SessionUsageTotals,
    "inputTokens" | "cacheReadTokens" | "cacheWriteTokens"
  >,
): number | null {
  const read = Math.max(0, totals.cacheReadTokens);
  const prompt =
    Math.max(0, totals.inputTokens) + read + Math.max(0, totals.cacheWriteTokens);
  if (!Number.isFinite(prompt) || prompt <= 0) {
    return null;
  }
  return Math.round((read / prompt) * 100);
}

/**
 * Dollars for a meter: `$0.08`, `<$0.01` under a cent, `$12` from $10 up.
 * Null for a value that is not a usable amount.
 */
export function formatCostUsd(cost: number | undefined): string | null {
  if (cost == null || !Number.isFinite(cost) || cost < 0) {
    return null;
  }
  if (cost === 0) {
    return "$0.00";
  }
  if (cost < 0.01) {
    return "<$0.01";
  }
  const cents = Math.round(cost * 100) / 100;
  if (cents >= 10) {
    return `$${Math.round(cost)}`;
  }
  return `$${cents.toFixed(2)}`;
}

/** What the context meter adds for the whole session, or null without totals. */
export function sessionUsageSummary(
  totals: SessionUsageTotals | undefined,
): { cost: string | null; cacheHit: string | null; line: string } | null {
  if (!totals) {
    return null;
  }
  const cost = formatCostUsd(totals.costUsd);
  const percent = sessionCacheHitPercent(totals);
  const cacheHit = percent === null ? null : `${percent}% cache hits`;
  const parts = [cost ? `${cost} this session` : null, cacheHit].filter(
    (part): part is string => part !== null,
  );
  return {
    cost,
    cacheHit,
    line: parts.length > 0 ? parts.join(" · ") : "No usage yet",
  };
}

/** Add one finished turn to the session totals (a fresh object). */
export function addTurnToTotals(
  totals: SessionUsageTotals | undefined,
  turn: TurnMetrics & { costUsd: number },
): SessionUsageTotals {
  return {
    turns: (totals?.turns ?? 0) + 1,
    inputTokens: (totals?.inputTokens ?? 0) + (turn.inputTokens ?? 0),
    outputTokens: (totals?.outputTokens ?? 0) + (turn.outputTokens ?? 0),
    cacheReadTokens: (totals?.cacheReadTokens ?? 0) + (turn.cacheReadTokens ?? 0),
    cacheWriteTokens:
      (totals?.cacheWriteTokens ?? 0) + (turn.cacheWriteTokens ?? 0),
    costUsd: (totals?.costUsd ?? 0) + turn.costUsd,
  };
}

/** Elapsed time for a running job: `12s`, `3m 05s`, `1h 02m`. */
export function formatJobElapsed(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000));
  if (total < 60) {
    return `${total}s`;
  }
  const minutes = Math.floor(total / 60);
  if (minutes < 60) {
    return `${minutes}m ${String(total % 60).padStart(2, "0")}s`;
  }
  const hours = Math.floor(minutes / 60);
  return `${hours}h ${String(minutes % 60).padStart(2, "0")}m`;
}

/** Same job list (ids, text, kind and start), so the reducer can keep identity. */
export function sameJobs(
  a: readonly AgentJob[] | undefined,
  b: readonly AgentJob[],
): boolean {
  if (!a || a.length !== b.length) {
    return false;
  }
  return a.every((job, index) => {
    const other = b[index];
    return (
      job.id === other.id &&
      job.description === other.description &&
      job.kind === other.kind &&
      job.startedAt === other.startedAt
    );
  });
}

/**
 * Slot 8b: lead nudge. A lead (started with role "lead", or one that has
 * started a worker) that writes 150+ code lines itself since its last
 * hand-off gets one message asking it to hand pieces out or give a reason.
 * Pure: no React or Tauri.
 */

export const LEAD_NUDGE_LINES = 150;

export type LeadState = {
  /** When the session became a lead. */
  since: number;
  /** Last hand-off (a started worker). Lines count from here. */
  handoffAt?: number;
  /** A nudge was queued at this time, for lines written after handoffAt. */
  nudgedAt?: number;
  /** Lines counted when nudged. */
  nudgeLines?: number;
  /** The lead's answer: the text after "Reason:", or "no reason given". */
  reason?: string;
};

export const NO_REASON = "no reason given";

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

/** Lenient restore from stored JSON; undefined when unusable. */
export function restoreLeadState(value: unknown): LeadState | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const raw = value as Record<string, unknown>;
  if (!finite(raw.since)) return undefined;
  return {
    since: raw.since,
    ...(finite(raw.handoffAt) ? { handoffAt: raw.handoffAt } : {}),
    ...(finite(raw.nudgedAt) ? { nudgedAt: raw.nudgedAt } : {}),
    ...(finite(raw.nudgeLines) ? { nudgeLines: raw.nudgeLines } : {}),
    ...(typeof raw.reason === "string" && raw.reason
      ? { reason: raw.reason.slice(0, 500) }
      : {}),
  };
}

/** The lead after it hands work out: lines count again from `at`. */
export function leadAfterHandoff(lead: LeadState | undefined, at: number): LeadState {
  return {
    since: lead?.since ?? at,
    handoffAt: at,
    ...(lead?.reason ? { reason: lead.reason } : {}),
    ...(lead?.nudgeLines != null ? { nudgeLines: lead.nudgeLines } : {}),
  };
}

/** Code lines the lead's own finished turns added since its last hand-off (or since it became lead). */
export function selfWrittenLines(
  turns: readonly { startedAt: number | null; additions: number; active: boolean }[],
  lead: LeadState,
): number {
  const from = lead.handoffAt ?? lead.since;
  return turns
    .filter((turn) => !turn.active && turn.startedAt != null && turn.startedAt >= from)
    .reduce((sum, turn) => sum + Math.max(0, turn.additions), 0);
}

/** True when this many lines call for a nudge and none was sent since the last hand-off. */
export function shouldNudge(lead: LeadState, lines: number): boolean {
  if (lines < LEAD_NUDGE_LINES) return false;
  return lead.nudgedAt == null || lead.nudgedAt < (lead.handoffAt ?? lead.since);
}

export function nudgeText(lines: number): string {
  return `You wrote ${lines} lines yourself with no hand-off. Hand pieces out (Settings → Models and roles) or reply with one line starting \`Reason:\``;
}

/** The text after the first line starting "Reason:", or undefined. */
export function readReason(reply: string): string | undefined {
  for (const line of reply.split(/\r?\n/)) {
    const match = /^\s*[*_>`-]*\s*Reason\s*:\s*(.+)$/i.exec(line);
    if (match) {
      const text = match[1].replace(/^[*_`\s]+|[*_`\s]+$/g, "");
      if (text) return text.slice(0, 300);
    }
  }
  return undefined;
}

/** One line for the lead's summary, once it was nudged. */
export function leadSummaryLine(lead: LeadState | undefined): string | undefined {
  if (!lead?.nudgedAt) return undefined;
  return `Lead wrote ${lead.nudgeLines ?? LEAD_NUDGE_LINES}+ lines itself. Reason: ${lead.reason ?? NO_REASON}`;
}

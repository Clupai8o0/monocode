import { describe, expect, it } from "vitest";
import {
  LEAD_NUDGE_LINES,
  leadAfterHandoff,
  leadSummaryLine,
  nudgeText,
  readReason,
  restoreLeadState,
  selfWrittenLines,
  shouldNudge,
} from "./leadNudge";

const turn = (startedAt: number, additions: number, active = false) => ({ startedAt, additions, active });

describe("lead nudge", () => {
  it("counts only finished turns since the last hand-off", () => {
    const lead = { since: 0, handoffAt: 100 };
    expect(selfWrittenLines([turn(50, 500), turn(100, 90), turn(200, 70), turn(300, 999, true)], lead)).toBe(160);
    expect(selfWrittenLines([turn(5, 10)], { since: 0 })).toBe(10);
  });

  it("nudges once per hand-off at 150 lines", () => {
    expect(LEAD_NUDGE_LINES).toBe(150);
    expect(shouldNudge({ since: 0 }, 149)).toBe(false);
    expect(shouldNudge({ since: 0 }, 150)).toBe(true);
    expect(shouldNudge({ since: 0, nudgedAt: 10 }, 400)).toBe(false);
    const after = leadAfterHandoff({ since: 0, nudgedAt: 10, reason: "x", nudgeLines: 160 }, 20);
    expect(after).toEqual({ since: 0, handoffAt: 20, reason: "x", nudgeLines: 160 });
    expect(shouldNudge(after, 150)).toBe(true);
  });

  it("asks with the spec's text", () => {
    expect(nudgeText(160)).toBe(
      "You wrote 160 lines yourself with no hand-off. Hand pieces out (Settings → Models and roles) or reply with one line starting `Reason:`",
    );
  });

  it("reads a Reason line, with light Markdown", () => {
    expect(readReason("Sure.\nReason: tight refactor")).toBe("tight refactor");
    expect(readReason("**Reason:** glue code only")).toBe("glue code only");
    expect(readReason("You said: reply with one line starting `Reason:`")).toBeUndefined();
    expect(readReason("no reason")).toBeUndefined();
  });

  it("summary line shows the reason or no reason given", () => {
    expect(leadSummaryLine({ since: 0 })).toBeUndefined();
    expect(leadSummaryLine({ since: 0, nudgedAt: 1, nudgeLines: 160 })).toBe(
      "Lead wrote 160+ lines itself. Reason: no reason given",
    );
    expect(leadSummaryLine({ since: 0, nudgedAt: 1, nudgeLines: 160, reason: "glue" })).toContain("Reason: glue");
  });

  it("restores leniently", () => {
    expect(restoreLeadState(null)).toBeUndefined();
    expect(restoreLeadState({ since: "x" })).toBeUndefined();
    expect(restoreLeadState({ since: 1, handoffAt: "bad", reason: "r" })).toEqual({ since: 1, reason: "r" });
  });
});

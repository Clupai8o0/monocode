import { describe, expect, it } from "vitest";
import type { Block } from "../../sessions/model/session";
import {
  CALENDAR_WEEKS,
  dayCount,
  dayKey,
  dayLevels,
  daysFrom,
  firstDay,
  monoTurnTimes,
  streak,
  weeksThatFit,
  type Contribution,
  type ContributionDay,
  type ContributionKind,
} from "./monoContributions";

// Fixed local midday so day boundaries never shift across time zones.
const NOW = new Date(2026, 9, 30, 12, 0, 0).getTime();

function at(daysAgo: number, hour = 12): number {
  const date = new Date(NOW);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - daysAgo,
    hour,
    0,
    0,
  ).getTime();
}

function item(
  kind: ContributionKind,
  reference: string,
  timestamp: number,
  additions = 0,
  deletions = 0,
): Contribution {
  return {
    sessionId: "s1",
    kind,
    reference,
    at: timestamp,
    additions,
    deletions,
  };
}

function day(count: number, date = "2026-10-30"): ContributionDay {
  return {
    date,
    commits: count,
    reviews: 0,
    opened: 0,
    merged: 0,
    turns: 0,
    additions: 0,
    deletions: 0,
  };
}

describe("daysFrom", () => {
  it("spans 26 weeks from the opening Sunday through today", () => {
    const days = daysFrom([], NOW);
    const start = firstDay(NOW);
    expect(start.getDay()).toBe(0);
    expect(days[0].date).toBe(dayKey(start));
    expect(days[days.length - 1].date).toBe(dayKey(NOW));
    const expectedLength = (CALENDAR_WEEKS - 1) * 7 + new Date(NOW).getDay() + 1;
    expect(days).toHaveLength(expectedLength);
  });

  it("places git contributions and Mono turns on the right local day", () => {
    const items = [
      item("commit", "abc", at(0, 9), 14, 3),
      item("review", "acme/app#1", at(0, 10)),
      item("opened", "acme/app#2", at(1, 14)),
      item("merged", "acme/app#2", at(0, 16)),
      // Before the 26-week window: ignored.
      item("commit", "old", at(300, 12), 5, 1),
    ];
    const turnTimes = [at(0, 8), at(0, 18), at(2, 11), at(300, 9)];
    const days = daysFrom(items, NOW, turnTimes);

    const today = days[days.length - 1];
    const yesterday = days[days.length - 2];
    const twoDaysAgo = days[days.length - 3];

    expect(today.commits).toBe(1);
    expect(today.reviews).toBe(1);
    expect(today.merged).toBe(1);
    expect(today.turns).toBe(2);
    expect(today.additions).toBe(14);
    expect(today.deletions).toBe(3);
    expect(dayCount(today)).toBe(5);

    expect(yesterday.opened).toBe(1);
    expect(dayCount(yesterday)).toBe(1);

    expect(twoDaysAgo.turns).toBe(1);
    expect(dayCount(twoDaysAgo)).toBe(1);

    expect(days.reduce((sum, entry) => sum + dayCount(entry), 0)).toBe(7);
  });

  it("gives every calendar day once across daylight-saving changes", () => {
    // Covers both northern-hemisphere and southern-hemisphere DST dates.
    for (const date of [
      new Date(2026, 3, 15, 12),
      new Date(2026, 10, 15, 12),
    ]) {
      const days = daysFrom([], date.getTime());
      expect(new Set(days.map((entry) => entry.date)).size).toBe(days.length);
    }
  });
});

it("splits active days into 4 intensity levels by quartile", () => {
  const days = [0, 1, 2, 3, 4, 5, 6, 7, 8].map((count) => day(count));
  expect(dayLevels(days)).toEqual([0, 1, 1, 1, 2, 2, 3, 3, 4]);
  expect(dayLevels([day(0), day(0)])).toEqual([0, 0]);
  expect(dayLevels([day(3)])).toEqual([1]);
});

it("counts a streak back from today or yesterday", () => {
  const run = (counts: number[]) => streak(counts.map((count) => day(count)));
  expect(run([1, 0, 2, 3, 1])).toBe(3);
  expect(run([1, 2, 3, 0])).toBe(3);
  expect(run([1, 0, 0])).toBe(0);
  expect(run([])).toBe(0);
});

it("keeps the latest weeks that fit a narrow width", () => {
  expect(weeksThatFit(258, 10, 8, 26)).toBe(26);
  expect(weeksThatFit(100, 10, 8, 26)).toBe(10);
  expect(weeksThatFit(1000, 10, 8, 26)).toBe(26);
  expect(weeksThatFit(0, 10, 8, 26)).toBe(1);
});

it("extracts timestamps from non-draft, non-internal user blocks", () => {
  const blocks: Block[] = [
    { id: "1", role: "user", text: "hi", startedAt: 1000 },
    { id: "2", role: "assistant", text: "hello" },
    { id: "3", role: "user", text: "follow up", sentAt: 2000 },
    { id: "4", role: "user", text: "draft", draft: true, startedAt: 3000 },
    { id: "5", role: "user", text: "hidden", internal: true, startedAt: 4000 },
    { id: "6", role: "user", text: "no timestamp" },
  ];
  expect(monoTurnTimes(blocks)).toEqual([1000, 2000]);
});


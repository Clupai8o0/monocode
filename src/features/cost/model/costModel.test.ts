import { afterEach, describe, expect, it, vi } from "vitest";
import type { CostRow } from "../data/costReport";
import {
  dailyBars,
  daysAgo,
  formatTokens,
  formatUsd,
  localToday,
  modelLabel,
  summarize,
  zoneOffsets,
} from "./costModel";

const today = "2026-01-03";
const opus: CostRow = {
  date: today,
  account: "claude:main",
  harness: "claude",
  model: "claude-opus-5-5",
  family: "opus",
  usd: 2,
  savedUsd: 0.5,
  inputTokens: 100,
  outputTokens: 20,
  cacheReadTokens: 60,
  cacheWriteTokens: 2,
  calls: 1,
};
const plan: CostRow = {
  ...opus,
  harness: "codex",
  account: "codex:codex",
  model: "gpt-6.3-astra",
  family: "gpt",
  usd: null,
  savedUsd: 0,
};

describe("summarize", () => {
  it("includes both ends of the selected local days and no other dates", () => {
    const rows = [
      { ...opus, date: "2026-01-04" },
      { ...opus, date: "2025-12-28", account: "claude:cx" },
      { ...plan, date: "2025-12-27" },
      opus,
      plan,
    ];
    const day = summarize(rows, today, today);
    expect(day).toMatchObject({ usd: 2, savedUsd: 0.5, planTokens: 182 });
    expect(day.accounts.map((a) => a.account)).toEqual([
      "claude:main",
      "codex:codex",
    ]);
    const week = summarize(rows, daysAgo(today, 6), today);
    expect(week).toMatchObject({ usd: 4, savedUsd: 1, planTokens: 182 });
    expect(week.accounts).toHaveLength(3);
    expect(week.models).toMatchObject([
      {
        model: opus.model,
        usd: 4,
        inputTokens: 200,
        outputTokens: 40,
        cacheReadTokens: 120,
      },
      { model: plan.model, usd: null, planTokens: 182 },
    ]);
  });

  it("sums every row, including identical rows, and keeps mixed and zero prices", () => {
    const rows = [opus, opus, { ...opus, usd: null, savedUsd: 0 }];
    const summary = summarize(rows, today, today);
    expect(summary.models).toMatchObject([
      {
        usd: 4,
        savedUsd: 1,
        planTokens: 182,
        cacheWriteTokens: 6,
        inputTokens: 300,
      },
    ]);
    expect(summary.accounts).toMatchObject([{ usd: 4, planTokens: 182 }]);
    expect(summarize([{ ...opus, usd: 0 }], today, today).models[0].usd).toBe(
      0,
    );
    expect(opus.inputTokens).toBe(100);
  });
});

describe("dailyBars", () => {
  it("keeps gaps, excludes plan tokens and stacks the same family together", () => {
    const bars = dailyBars(
      [
        { ...opus, family: "haiku", usd: 1 },
        { ...plan, date: "2026-01-02" },
        { ...opus, date: "2025-12-20" },
        opus,
        { ...opus, account: "claude:cx" },
      ],
      today,
      14,
    );
    expect(bars).toHaveLength(14);
    expect(bars[0].date).toBe("2025-12-21");
    expect(
      bars.slice(0, 13).every((bar) => bar.total === 0 && !bar.segments.length),
    ).toBe(true);
    expect(bars[13]).toMatchObject({
      date: today,
      total: 5,
      segments: [
        { family: "opus", usd: 4 },
        { family: "haiku", usd: 1 },
      ],
    });
  });
});

describe("cost display", () => {
  it("rounds long totals and gives Claude models short names", () => {
    expect([0, 3.456, 120.2, 1234.5].map(formatUsd)).toEqual([
      "$0.00",
      "$3.46",
      "$120",
      "$1,235",
    ]);
    expect([950, 12_400, 3_400_000, 2_100_000_000].map(formatTokens)).toEqual([
      "950",
      "12K",
      "3.4M",
      "2.1B",
    ]);
    expect(modelLabel(opus.model)).toBe("Opus 5.5");
    expect(modelLabel("claude-sonnet-5")).toBe("Sonnet 5");
    expect(modelLabel(plan.model)).toBe(plan.model);
    expect(modelLabel("grok-4.7-build")).toBe("grok-4.7-build");
    expect(modelLabel("gemini-4-neon")).toBe("gemini-4-neon");
  });
});

describe("local dates", () => {
  afterEach(() => vi.unstubAllEnvs());

  it("dates local midnight and pinpoints DST even when the scan starts off the hour", () => {
    vi.stubEnv("TZ", "Australia/Melbourne");
    const now = Date.parse("2026-10-12T13:07:15Z");
    expect(localToday(new Date(now))).toBe("2026-10-13");
    const offsets = zoneOffsets(now, 28);
    expect(offsets.map(([, seconds]) => seconds)).toEqual([36_000, 39_600]);
    expect(offsets[1][0]).toBe(Date.parse("2026-10-03T16:00:00Z") / 1000);
    expect(daysAgo("2026-10-05", 2)).toBe("2026-10-03");
  });
});

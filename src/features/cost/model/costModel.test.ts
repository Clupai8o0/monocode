import { afterEach, describe, expect, it, vi } from "vitest";
import type { CostRow } from "../data/costReport";
import {
  dailyBars,
  daysAgo,
  formatTokens,
  formatUsd,
  localToday,
  modelLabel,
  projectLabels,
  projectOwner,
  summarize,
  zoneOffsets,
} from "./costModel";

const today = "2026-01-03";
const opus: CostRow = {
  date: today,
  account: "claude:main",
  project: "/p/app",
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

describe("projects", () => {
  it("adds up to the total and puts calls without a project last", () => {
    const rows = [
      { ...opus, project: null, usd: 50 },
      { ...plan, project: "/p/site" },
      { ...opus, project: "/p/app/ios", usd: 3 },
      opus,
      { ...opus, project: "/p/site", date: "2025-12-01", usd: 90 },
    ];
    const summary = summarize(rows, today, today, projectOwner(["/p/app"]));
    expect(summary.projects).toEqual([
      { project: "/p/app", usd: 5, planTokens: 0 },
      { project: "/p/site", usd: null, planTokens: 182 },
      { project: null, usd: 50, planTokens: 0 },
    ]);
    expect(summary.usd).toBe(55);
  });

  it("counts a repo under the closest known project, never a lookalike", () => {
    const owner = projectOwner(["/p/app", "/p/app/server/", "/p"]);
    expect(owner("/p/app/ios")).toBe("/p/app");
    expect(owner("/p/app/server/db")).toBe("/p/app/server/");
    expect(owner("/p/application")).toBe("/p");
    expect(owner("/q/app")).toBe("/q/app");
  });

  it("names two projects with one folder name by their parent too", () => {
    expect([...projectLabels(["/p/app", "/q/app", "/p/site"]).values()]).toEqual(
      ["p/app", "q/app", "site"],
    );
    expect(projectLabels(["/p/app"], { "/p/app": "Shop" }).get("/p/app")).toBe(
      "Shop",
    );
  });

  it("reads rows from a build that sends no project", () => {
    const { project: _, ...old } = opus;
    expect(summarize([old as CostRow], today, today).projects).toEqual([
      { project: null, usd: 2, planTokens: 0 },
    ]);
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

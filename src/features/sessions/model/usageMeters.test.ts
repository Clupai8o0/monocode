import { describe, expect, it } from "vitest";
import {
  addTurnToTotals,
  formatCostUsd,
  formatJobElapsed,
  sameJobs,
  sessionCacheHitPercent,
  sessionUsageSummary,
} from "./usageMeters";

const totals = {
  turns: 3,
  costTurns: 3,
  inputTokens: 100,
  outputTokens: 400,
  cacheReadTokens: 800,
  cacheWriteTokens: 100,
  costUsd: 0.084,
};

describe("sessionCacheHitPercent", () => {
  it("is cache reads over all prompt tokens, as a whole percent", () => {
    expect(sessionCacheHitPercent(totals)).toBe(80);
    expect(
      sessionCacheHitPercent({
        inputTokens: 2,
        cacheReadTokens: 1,
        cacheWriteTokens: 0,
      }),
    ).toBe(33);
  });

  it("has no percent before any prompt tokens", () => {
    expect(
      sessionCacheHitPercent({
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
      }),
    ).toBeNull();
  });

  it("is 0 when nothing came from the cache", () => {
    expect(
      sessionCacheHitPercent({
        inputTokens: 50,
        cacheReadTokens: 0,
        cacheWriteTokens: 50,
      }),
    ).toBe(0);
  });
});

describe("formatCostUsd", () => {
  it("shows cents", () => {
    expect(formatCostUsd(0.08)).toBe("$0.08");
    expect(formatCostUsd(0.084)).toBe("$0.08");
    expect(formatCostUsd(0.01)).toBe("$0.01");
    expect(formatCostUsd(1.5)).toBe("$1.50");
    expect(formatCostUsd(9.99)).toBe("$9.99");
  });

  it("says under a cent for tiny amounts", () => {
    expect(formatCostUsd(0.0001)).toBe("<$0.01");
    expect(formatCostUsd(0.0099)).toBe("<$0.01");
  });

  it("drops decimals from $10 up, including amounts that round there", () => {
    expect(formatCostUsd(10)).toBe("$10");
    expect(formatCostUsd(12.49)).toBe("$12");
    expect(formatCostUsd(123.6)).toBe("$124");
    expect(formatCostUsd(9.996)).toBe("$10");
  });

  it("shows zero and rejects values that are not amounts", () => {
    expect(formatCostUsd(0)).toBe("$0.00");
    expect(formatCostUsd(undefined)).toBeNull();
    expect(formatCostUsd(-1)).toBeNull();
    expect(formatCostUsd(Number.NaN)).toBeNull();
    expect(formatCostUsd(Number.POSITIVE_INFINITY)).toBeNull();
  });
});

describe("sessionUsageSummary", () => {
  it("is null without totals", () => {
    expect(sessionUsageSummary(undefined)).toBeNull();
  });

  it("joins cost, tokens, and cache hits when all turns have cost", () => {
    expect(sessionUsageSummary(totals)).toEqual({
      cost: "$0.08",
      tokens: "1.4K tokens",
      cacheHit: "80% cache hits",
      line: "$0.08 this session · 1.4K tokens · 80% cache hits",
    });
  });

  it("omits cost when no turns reported cost", () => {
    expect(
      sessionUsageSummary({
        ...totals,
        costTurns: 0,
        costUsd: 0,
      }),
    ).toEqual({
      cost: null,
      tokens: "1.4K tokens",
      cacheHit: "80% cache hits",
      line: "1.4K tokens · 80% cache hits",
    });
  });

  it("notes partial cost coverage when only some turns reported cost", () => {
    expect(
      sessionUsageSummary({
        ...totals,
        turns: 3,
        costTurns: 1,
        costUsd: 0.084,
      }),
    ).toEqual({
      cost: "$0.08",
      tokens: "1.4K tokens",
      cacheHit: "80% cache hits",
      line: "$0.08 (1 of 3 turns) · 1.4K tokens · 80% cache hits",
    });
  });

  it("leaves out the cache rate with no prompt tokens", () => {
    expect(
      sessionUsageSummary({
        ...totals,
        inputTokens: 0,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: 0.003,
      })?.line,
    ).toBe("<$0.01 this session · 400 tokens");
  });
});

describe("addTurnToTotals", () => {
  it("treats a host snapshot saved before costTurns as all turns priced", () => {
    const legacy = { turns: 2, inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: 0.04 } as unknown as Parameters<typeof addTurnToTotals>[0];
    expect(addTurnToTotals(legacy, { inputTokens: 1, costUsd: 0.01 })).toMatchObject({ turns: 3, costTurns: 3 });
    expect(addTurnToTotals(legacy, { inputTokens: 1 })).toMatchObject({ turns: 3, costTurns: 2 });
  });

  it("starts totals on the first turn and adds after", () => {
    const first = addTurnToTotals(undefined, {
      inputTokens: 10,
      costUsd: 0.5,
    });
    expect(first).toEqual({
      turns: 1,
      costTurns: 1,
      inputTokens: 10,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: 0.5,
    });
    const second = addTurnToTotals(first, {
      outputTokens: 4,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      costUsd: 0.25,
    });
    expect(second).toEqual({
      turns: 2,
      costTurns: 2,
      inputTokens: 10,
      outputTokens: 4,
      cacheReadTokens: 3,
      cacheWriteTokens: 2,
      costUsd: 0.75,
    });
    expect(first.turns).toBe(1);
  });

  it("accumulates tokens without cost without incrementing costTurns", () => {
    const first = addTurnToTotals(undefined, {
      inputTokens: 140,
      outputTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
    });
    expect(first).toEqual({
      turns: 1,
      costTurns: 0,
      inputTokens: 140,
      outputTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      costUsd: 0,
    });
    const second = addTurnToTotals(first, {
      inputTokens: 60,
      costUsd: 0.02,
    });
    expect(second).toEqual({
      turns: 2,
      costTurns: 1,
      inputTokens: 200,
      outputTokens: 20,
      cacheReadTokens: 40,
      cacheWriteTokens: 10,
      costUsd: 0.02,
    });
  });
});

describe("formatJobElapsed", () => {
  it("formats seconds, minutes and hours", () => {
    expect(formatJobElapsed(0)).toBe("0s");
    expect(formatJobElapsed(12_400)).toBe("12s");
    expect(formatJobElapsed(59_999)).toBe("59s");
    expect(formatJobElapsed(60_000)).toBe("1m 00s");
    expect(formatJobElapsed(185_000)).toBe("3m 05s");
    expect(formatJobElapsed(3_600_000 + 2 * 60_000 + 30_000)).toBe("1h 02m");
  });

  it("never goes negative when the clock lags the start", () => {
    expect(formatJobElapsed(-5_000)).toBe("0s");
  });
});

describe("sameJobs", () => {
  const job = { id: "a", description: "x", kind: "shell" as const, startedAt: 1 };
  it("compares by value", () => {
    expect(sameJobs([job], [{ ...job }])).toBe(true);
    expect(sameJobs(undefined, [job])).toBe(false);
    expect(sameJobs([job], [{ ...job, startedAt: 2 }])).toBe(false);
    expect(sameJobs([job], [job, { ...job, id: "b" }])).toBe(false);
  });
});

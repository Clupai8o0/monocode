import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountModelFallback,
  clearAccountModelCache,
  loadAccountModels,
  parseAccountModels,
} from "./accountModels";

// Shape of `model/list` from codex app-server 0.173 on a lower ChatGPT plan.
const lowerPlanRows = [
  { model: "gpt-reserve", displayName: "GPT-Reserve", hidden: true, isDefault: false },
  {
    model: "gpt-6-luna",
    displayName: "GPT-6-Luna",
    hidden: false,
    isDefault: true,
    supportedReasoningEfforts: [
      { reasoningEffort: "low" },
      { reasoningEffort: "medium" },
      { reasoningEffort: "high" },
    ],
    defaultReasoningEffort: "medium",
  },
  { model: "gpt-5.6-luna", displayName: "GPT-5.6-Luna", hidden: false, isDefault: false },
];

describe("accountModelFallback", () => {
  const models = parseAccountModels(lowerPlanRows);

  it("swaps a model the plan lacks for the plan's default", () => {
    const fallback = accountModelFallback("gpt-6.2-sol", "high", models);
    expect(fallback?.model).toBe("gpt-6-luna");
    expect(fallback?.effort).toBeUndefined();
    expect(fallback?.notice).toContain("gpt-6.2-sol");
    expect(fallback?.notice).toContain("GPT-6-Luna");
  });

  it("resets an effort the fallback model does not offer", () => {
    expect(accountModelFallback("gpt-6.2-sol", "xhigh", models)?.effort).toBe(
      "medium",
    );
  });

  it("keeps listed models, hidden ones included", () => {
    expect(accountModelFallback("gpt-5.6-luna", "high", models)).toBeNull();
    expect(accountModelFallback("gpt-reserve", undefined, models)).toBeNull();
  });

  it("does nothing without a list or a requested model", () => {
    expect(accountModelFallback("gpt-6.2-sol", "high", null)).toBeNull();
    expect(accountModelFallback("gpt-6.2-sol", "high", [])).toBeNull();
    expect(accountModelFallback("", "high", models)).toBeNull();
  });
});

describe("loadAccountModels", () => {
  beforeEach(() => clearAccountModelCache());

  it("asks for hidden models, follows pages and caches per account", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: lowerPlanRows.slice(0, 2), nextCursor: "p2" })
      .mockResolvedValueOnce({ data: lowerPlanRows.slice(2), nextCursor: null });
    const first = await loadAccountModels("account-b", list);
    expect(first?.map((entry) => entry.model)).toEqual([
      "gpt-reserve",
      "gpt-6-luna",
      "gpt-5.6-luna",
    ]);
    expect(list).toHaveBeenNthCalledWith(1, { includeHidden: true });
    expect(list).toHaveBeenNthCalledWith(2, { includeHidden: true, cursor: "p2" });
    await loadAccountModels("account-b", list);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("returns null on error or timeout so the turn still runs", async () => {
    expect(
      await loadAccountModels("account-c", () => Promise.reject(new Error("x"))),
    ).toBeNull();
    expect(
      await loadAccountModels("account-d", () => new Promise(() => undefined), 10),
    ).toBeNull();
  });
});

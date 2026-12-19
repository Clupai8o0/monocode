import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  accountModelFallback,
  clearAccountModelCache,
  loadAccountModels,
  parseAccountModels,
  withoutStaleEffort,
} from "./accountModels";

// Shape of `model/list` from codex app-server 0.173 on a lower ChatGPT plan.
const lowerPlanRows = [
  {
    model: "gpt-reserve",
    displayName: "GPT-Reserve",
    hidden: true,
    isDefault: false,
  },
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
  {
    model: "gpt-5.6-luna",
    displayName: "GPT-5.6-Luna",
    hidden: false,
    isDefault: false,
  },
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

  it("uses a supported effort even if the advertised default is stale", () => {
    const list = parseAccountModels([
      {
        slug: "other",
        supportedReasoningEfforts: ["low"],
        defaultReasoningEffort: "high",
      },
    ]);
    expect(accountModelFallback("missing", "xhigh", list)?.effort).toBe("low");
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
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks for hidden models, follows pages and caches per account", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({
        data: lowerPlanRows.slice(0, 2),
        nextCursor: "p2",
      })
      .mockResolvedValueOnce({
        data: lowerPlanRows.slice(2),
        nextCursor: null,
      });
    const first = await loadAccountModels("account-b", list);
    expect(first?.map((entry) => entry.model)).toEqual([
      "gpt-reserve",
      "gpt-6-luna",
      "gpt-5.6-luna",
    ]);
    expect(list).toHaveBeenNthCalledWith(1, { includeHidden: true });
    expect(list).toHaveBeenNthCalledWith(2, {
      includeHidden: true,
      cursor: "p2",
    });
    await loadAccountModels("account-b", list);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("separates logins and refreshes after five minutes", async () => {
    vi.useFakeTimers();
    const list = vi.fn().mockResolvedValue({ data: lowerPlanRows });
    await loadAccountModels("account-a", list);
    await loadAccountModels("account-b", list);
    vi.advanceTimersByTime(299_999);
    await loadAccountModels("account-a", list);
    expect(list).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    await loadAccountModels("account-a", list);
    expect(list).toHaveBeenCalledTimes(3);
  });

  it("never assumes an empty or incomplete list proves a model is missing", async () => {
    const list = vi
      .fn()
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: lowerPlanRows, nextCursor: "more" })
      .mockRejectedValueOnce(new Error("no second page"))
      .mockResolvedValueOnce({ data: lowerPlanRows });
    expect(await loadAccountModels("account-a", list)).toBeNull();
    expect(await loadAccountModels("account-a", list)).toBeNull();
    expect(await loadAccountModels("account-a", list)).toHaveLength(3);
  });

  it("caps all pages together at five seconds", async () => {
    vi.useFakeTimers();
    const list = vi
      .fn()
      .mockImplementationOnce(
        () =>
          new Promise((resolve) => {
            setTimeout(
              () => resolve({ data: lowerPlanRows, nextCursor: "more" }),
              4_000,
            );
          }),
      )
      .mockImplementationOnce(() => new Promise(() => undefined));
    const pending = loadAccountModels("account-a", list);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(list).toHaveBeenCalledTimes(2);
    expect(await pending).toBeNull();
  });

  it("returns null on error or timeout so the turn still runs", async () => {
    expect(
      await loadAccountModels("account-c", () =>
        Promise.reject(new Error("x")),
      ),
    ).toBeNull();
    expect(
      await loadAccountModels(
        "account-d",
        () => new Promise(() => undefined),
        10,
      ),
    ).toBeNull();
  });
});

describe("withoutStaleEffort", () => {
  const event = {
    type: "session.configChanged" as const,
    model: "codex:gpt-6-luna",
    modelSettings: { reasoningEffort: "medium" },
  };

  it("applies the fallback's effort when nobody changed it", () => {
    const sent = { reasoningEffort: "xhigh" };
    expect(withoutStaleEffort(event, sent, { ...sent })).toBe(event);
    expect(withoutStaleEffort(event, undefined, undefined)).toBe(event);
  });

  it("keeps an effort picked while the models loaded, and still swaps the model", () => {
    expect(
      withoutStaleEffort(
        event,
        { reasoningEffort: "xhigh" },
        { reasoningEffort: "low" },
      ),
    ).toEqual({
      type: "session.configChanged",
      model: "codex:gpt-6-luna",
      modelSettings: {},
    });
  });
});

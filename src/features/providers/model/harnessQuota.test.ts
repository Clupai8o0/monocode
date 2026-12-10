// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { harnessQuotaUntil, SMOKE_ACCOUNTS_KEY } from "./autoAccount";
import { loadHarnessUsage, setHarnessUsageFetchers } from "./harnessUsage";
import { clearCursorUsageCache, loadCursorUsage } from "./cursorUsage";

afterEach(() => {
  localStorage.clear();
  clearCursorUsageCache();
});

describe("slot 8b: harnessQuotaUntil", () => {
  it("is out only when every account is at 0, until the first reset", () => {
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({ "codex:default": { headroom: 0, resetsAt: 5_000 } }),
    );
    expect(harnessQuotaUntil("codex", 1_000)).toBe(5_000);
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({ "codex:default": { headroom: 0, resetsAt: "+30m" } }),
    );
    expect(harnessQuotaUntil("codex", 1_000)).toBe(1_000 + 30 * 60_000);
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({ "codex:default": { headroom: 0 } }),
    );
    expect(harnessQuotaUntil("codex", 1_000)).toBeNull();
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({ "codex:default": { headroom: 40 } }),
    );
    expect(harnessQuotaUntil("codex", 1_000)).toBeUndefined();
    expect(harnessQuotaUntil("cursor", 1_000)).toBeUndefined();
  });

  it("uses cached Antigravity model groups and strips app model prefixes", async () => {
    setHarnessUsageFetchers({
      antigravity: async () =>
        JSON.stringify({
          command: {
            data: {
              groups: [
                {
                  name: "Claude and GPT models",
                  buckets: [
                    {
                      id: "3p",
                      window: "weekly",
                      remaining_fraction: 0,
                      reset_time: 1_800_000_100_000,
                    },
                  ],
                },
                {
                  name: "Gemini Models",
                  buckets: [
                    { id: "gemini", window: "weekly", remaining_fraction: 1 },
                  ],
                },
              ],
            },
          },
        }),
    });
    await loadHarnessUsage("antigravity", true);
    expect(
      harnessQuotaUntil(
        "antigravity",
        1_800_000_000_000,
        undefined,
        "antigravity:claude-opus-5-5-high",
      ),
    ).toBe(1_800_000_100_000);
    expect(
      harnessQuotaUntil("antigravity", 1_800_000_000_000, undefined, "gpt-6"),
    ).toBe(1_800_000_100_000);
    expect(harnessQuotaUntil("antigravity", 1_800_000_000_000)).toBeUndefined();
  });

  it("uses cached Grok and OpenRouter limits", async () => {
    setHarnessUsageFetchers({
      grok: async () => '{"usedPercent":100}',
      opencode: async () => '{"data":{"limit":1,"usage":1}}',
    });
    await Promise.all([
      loadHarnessUsage("grok", true),
      loadHarnessUsage("opencode", true),
    ]);
    expect(harnessQuotaUntil("grok")).toBeNull();
    expect(harnessQuotaUntil("opencode")).toBeNull();
  });

  it("only considers Cursor's Auto pool", async () => {
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      '{"planUsage":{"autoPercentUsed":20,"apiPercentUsed":100},"billingCycleEnd":1800000100000}',
    );
    await loadCursorUsage();
    expect(harnessQuotaUntil("cursor")).toBeUndefined();
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      '{"planUsage":{"autoPercentUsed":100},"billingCycleEnd":1800000100000}',
    );
    await loadCursorUsage();
    expect(harnessQuotaUntil("cursor")).toBe(1_800_000_100_000);
    // Once the cycle's reset has passed, an old cache no longer blocks Cursor.
    expect(harnessQuotaUntil("cursor", 1_800_000_100_001)).toBeUndefined();
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      '{"planUsage":{"autoPercentUsed":100}}',
    );
    await loadCursorUsage();
    expect(harnessQuotaUntil("cursor")).toBeNull();
  });
});

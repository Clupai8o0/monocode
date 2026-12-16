// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

describe("slot 11c: quota writer readings", () => {
  it("keeps a reading's own age across heartbeats", async () => {
    vi.resetModules();
    const usage = await import("./harnessUsage");
    usage.setHarnessUsageFetchers({
      grok: async () => '{"used":10,"limit":10}',
      antigravity: async () => "",
      opencode: async () => "",
    });
    vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    await usage.loadHarnessUsage("grok");
    vi.spyOn(Date, "now").mockReturnValue(1_000_000 + 30 * 60_000);
    const { buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const snapshot = buildQuotaSnapshot();
    expect(snapshot.pools.grok[0].updatedAt).toBe(1_000_000);
    expect(snapshot.savedAt).toBe(1_000_000 + 30 * 60_000);
    vi.restoreAllMocks();
  });

  it("keeps unexpired readings from the last snapshot until replacements arrive", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(2_000_000);
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const old = JSON.stringify({
      v: 1,
      savedAt: 2_000_000 - 60_000,
      until: {},
      pools: { grok: [{ group: "Plan", usedPercent: 100, resetsAt: null, updatedAt: 2_000_000 - 60_000 }] },
    });
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(
      async (text) => void saved.push(text),
      async () => old,
    );
    await vi.advanceTimersByTimeAsync(1_500);
    stop();
    expect(saved).toHaveLength(1);
    expect(JSON.parse(saved[0]).pools.grok[0].usedPercent).toBe(100);
  });

  it("keeps fresh whole-harness limits and their original ages in a new window", async () => {
    vi.useFakeTimers();
    const now = 8_000_000;
    vi.setSystemTime(now);
    const { startQuotaSnapshotSync, buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const old = {
      v: 1, savedAt: now - 1_000, pools: {},
      until: { claude: null, codex: now + 60_000, cursor: null },
      untilAt: { claude: now - 59 * 60_000, codex: now - 30_000 },
      panopticUntil: { claude: null, codex: null, cursor: now - 1 },
      panopticUntilAt: { claude: now - 61 * 60_000, codex: now - 50_000 },
    };
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(async (text) => void saved.push(text), async () => JSON.stringify(old));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(JSON.parse(saved[0])).toMatchObject({
      until: old.until,
      untilAt: { ...old.untilAt, cursor: old.savedAt },
      panopticUntilAt: { codex: now - 50_000 },
    });
    expect(JSON.parse(saved[0]).panopticUntil).toEqual({ codex: null });
    expect(buildQuotaSnapshot(now + 61_000).until).toEqual({ cursor: null });
    stop();
  });

  it("clears carried exhaustion once a fresh cache shows room", async () => {
    vi.useFakeTimers();
    const { startQuotaSnapshotSync, buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const { idleRateLimits } = await import("./rateLimits");
    const cache = await import("./rateLimitsCache");
    const cursor = await import("./cursorUsage");
    const old = { v: 1, savedAt: Date.now(), pools: {}, until: { codex: null, cursor: null } };
    const stop = startQuotaSnapshotSync(async () => undefined, async () => JSON.stringify(old));
    await vi.advanceTimersByTimeAsync(1_500);
    expect(buildQuotaSnapshot().until).toEqual(old.until);
    cache.setCachedRateLimits("codex", "default", {
      ...idleRateLimits("codex"), status: "ok", updatedAt: Date.now(),
      session: { usedPercent: 20, windowMinutes: 300, resetsAt: null },
    });
    localStorage.setItem("monocode.smoke.cursorUsage", '{"planUsage":{"autoPercentUsed":20}}');
    await cursor.loadCursorUsage();
    expect(buildQuotaSnapshot().until).toEqual({});
    cache.clearCachedRateLimits();
    cursor.clearCursorUsageCache();
    expect(buildQuotaSnapshot().until).toEqual({});
    stop();
    localStorage.clear();
  });

  it("does not bring back an old reading after a newer one and a failed fetch", async () => {
    vi.resetModules();
    const usage = await import("./harnessUsage");
    let mode: "full" | "low" | "fail" = "low";
    usage.setHarnessUsageFetchers({
      grok: async () => {
        if (mode === "fail") throw new Error("down");
        return JSON.stringify({ used: mode === "full" ? 10 : 1, limit: 10 });
      },
      antigravity: async () => "",
      opencode: async () => "",
    });
    const { buildQuotaSnapshot, startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    vi.useFakeTimers();
    vi.setSystemTime(3_000_000);
    const old = JSON.stringify({
      v: 1, savedAt: 3_000_000 - 1000, until: {},
      pools: { grok: [{ group: "Plan", usedPercent: 100, resetsAt: null, updatedAt: 3_000_000 - 1000 }] },
    });
    const stop = startQuotaSnapshotSync(async () => undefined, async () => old);
    await vi.advanceTimersByTimeAsync(1_500);
    await usage.loadHarnessUsage("grok", true);
    expect(buildQuotaSnapshot().pools.grok[0].usedPercent).toBe(10);
    mode = "fail";
    await usage.loadHarnessUsage("grok", true);
    expect(buildQuotaSnapshot().pools.grok[0].usedPercent).toBe(10);
    stop();
  });

  it("holds every flush until the saved snapshot has loaded", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(4_000_000);
    const usage = await import("./harnessUsage");
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const saved: string[] = [];
    let release: (text: string | null) => void = () => undefined;
    const stop = startQuotaSnapshotSync(
      async (text) => void saved.push(text),
      () => new Promise<string | null>((resolve) => (release = resolve)),
    );
    usage.setHarnessUsageFetchers({ grok: async () => "", antigravity: async () => "", opencode: async () => "" });
    await usage.loadHarnessUsage("grok", true);
    await vi.advanceTimersByTimeAsync(3_000);
    expect(saved).toHaveLength(0);
    release(null);
    await vi.advanceTimersByTimeAsync(1_500);
    expect(saved.length).toBeGreaterThan(0);
    stop();
  });

  it("stamps whole-harness readings with their own age", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(5_000_000);
    const { buildQuotaSnapshot, startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { SMOKE_ACCOUNTS_KEY } = await import("./autoAccount");
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 0 } }));
    const stop = startQuotaSnapshotSync(async () => undefined, async () => null);
    await vi.advanceTimersByTimeAsync(1_500);
    vi.setSystemTime(5_000_000 + 30 * 60_000);
    expect(buildQuotaSnapshot().untilAt?.codex).toBe(5_000_000);
    stop();
    localStorage.clear();
  });

  it("ages each whole harness by its own cache, not by other harnesses' refreshes", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(6_000_000);
    const { buildQuotaSnapshot, startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { SMOKE_ACCOUNTS_KEY } = await import("./autoAccount");
    const cursor = await import("./cursorUsage");
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 0 } }));
    const stop = startQuotaSnapshotSync(async () => undefined, async () => null);
    await vi.advanceTimersByTimeAsync(1_500);
    vi.setSystemTime(6_000_000 + 50 * 60_000);
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      '{"planUsage":{"autoPercentUsed":100},"billingCycleEnd":1800000100000}',
    );
    await cursor.loadCursorUsage();
    vi.setSystemTime(6_000_000 + 70 * 60_000);
    const snapshot = buildQuotaSnapshot();
    expect(snapshot.untilAt?.codex).toBe(6_000_000);
    expect(snapshot.untilAt?.cursor).toBe(6_000_000 + 50 * 60_000);
    stop();
    localStorage.clear();
  });

  it("keeps a good reading the moment it arrives, before the debounced write", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(7_000_000);
    const usage = await import("./harnessUsage");
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    let fail = false;
    usage.setHarnessUsageFetchers({
      grok: async () => {
        if (fail) throw new Error("down");
        return '{"used":1,"limit":10}';
      },
      antigravity: async () => "",
      opencode: async () => "",
    });
    const old = JSON.stringify({
      v: 1, savedAt: 7_000_000 - 1000, until: {},
      pools: { grok: [{ group: "Plan", usedPercent: 100, resetsAt: null, updatedAt: 7_000_000 - 1000 }] },
    });
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(async (text) => void saved.push(text), async () => old);
    await vi.advanceTimersByTimeAsync(0);
    await usage.loadHarnessUsage("grok", true);
    fail = true;
    await usage.loadHarnessUsage("grok", true);
    await vi.advanceTimersByTimeAsync(1_500);
    stop();
    expect(JSON.parse(saved[0]).pools.grok[0].usedPercent).toBe(10);
  });

  it("never lets the loaded snapshot overwrite a reading captured this session", async () => {
    vi.resetModules();
    vi.useFakeTimers();
    vi.setSystemTime(8_000_000);
    const usage = await import("./harnessUsage");
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    let fail = false;
    usage.setHarnessUsageFetchers({
      grok: async () => {
        if (fail) throw new Error("down");
        return '{"used":1,"limit":10}';
      },
      antigravity: async () => "",
      opencode: async () => "",
    });
    const saved: string[] = [];
    let release: (text: string | null) => void = () => undefined;
    const stop = startQuotaSnapshotSync(
      async (text) => void saved.push(text),
      () => new Promise<string | null>((resolve) => (release = resolve)),
    );
    await usage.loadHarnessUsage("grok", true);
    fail = true;
    await usage.loadHarnessUsage("grok", true);
    release(
      JSON.stringify({
        v: 1, savedAt: 8_000_000 - 1000, until: {},
        pools: { grok: [{ group: "Plan", usedPercent: 100, resetsAt: null, updatedAt: 8_000_000 - 1000 }] },
      }),
    );
    await vi.advanceTimersByTimeAsync(1_500);
    stop();
    expect(JSON.parse(saved[0]).pools.grok[0].usedPercent).toBe(10);
  });

  describe("freshness follows the oldest eligible account per table", () => {
    const exhausted = (updatedAt: number) => ({
      provider: "codex" as const,
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: null },
      weekly: null,
      monthly: null,
      resetCredits: null,
      updatedAt,
      error: null,
      status: "ok" as const,
    });

    it("one account's refresh does not keep another's old reading valid", async () => {
      vi.resetModules();
      vi.useFakeTimers();
      vi.setSystemTime(9_000_000);
      const { buildQuotaSnapshot } = await import("./harnessQuotaWriter");
      const cache = await import("./rateLimitsCache");
      const accounts = await import("./providerAccounts");
      accounts.saveProviderAccount({ id: "work", provider: "codex", label: "Work" });
      cache.setCachedRateLimits("codex", "default", exhausted(9_000_000 - 70 * 60_000));
      cache.setCachedRateLimits("codex", "work", exhausted(9_000_000));
      expect(buildQuotaSnapshot().untilAt?.codex).toBe(9_000_000 - 70 * 60_000);
      localStorage.clear();
    });

    it("the Panoptic-only seat's refresh does not freshen the normal table", async () => {
      vi.resetModules();
      vi.useFakeTimers();
      vi.setSystemTime(9_500_000);
      const { buildQuotaSnapshot } = await import("./harnessQuotaWriter");
      const cache = await import("./rateLimitsCache");
      const accounts = await import("./providerAccounts");
      accounts.saveProviderAccount({ id: "meter-codex3", provider: "codex", label: "codex-3" });
      cache.setCachedRateLimits("codex", "default", exhausted(9_500_000 - 70 * 60_000));
      cache.setCachedRateLimits("codex", "meter-codex3", exhausted(9_500_000));
      const snapshot = buildQuotaSnapshot();
      expect(snapshot.untilAt?.codex).toBe(9_500_000 - 70 * 60_000);
      expect(snapshot.panopticUntilAt?.codex).toBe(9_500_000 - 70 * 60_000);
      localStorage.clear();
    });
  });
});

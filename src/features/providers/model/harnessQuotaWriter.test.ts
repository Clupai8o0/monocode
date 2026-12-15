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
});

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
});

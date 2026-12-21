// @vitest-environment happy-dom
import { describe, expect, it, vi } from "vitest";
import { poolReadings, windowRouting } from "./routingMeters";
import { clearCursorUsageCache, loadCursorUsage } from "./cursorUsage";
import { snapshotQuotaUntil, snapshotRouting } from "./harnessQuotaSnapshot";
import { buildQuotaSnapshot } from "./harnessQuotaWriter";
import { loadHarnessUsage, setHarnessUsageFetchers } from "./harnessUsage";
import { harnessQuotaUntil } from "./autoAccount";
import { errorRateLimits, idleRateLimits } from "./rateLimits";
import { setCachedRateLimits, clearCachedRateLimits } from "./rateLimitsCache";
import { pickForRole } from "../../orchestration/model/modelRoles";
import { DEFAULT_ROUTING, meterState } from "../../orchestration/model/routingPolicy";

const now = 1_800_000_000_000;
const hour = 3_600_000;
const short = { group: "Plan", label: "5h", usedPercent: 73, resetsAt: now + hour };

it("does not freshen a long window after a failed refresh or lift a timed quota block", () => {
  const at = Date.now();
  const limits = {
    ...idleRateLimits("codex"), updatedAt: at - 2 * hour, status: "ok" as const,
    weekly: { usedPercent: 57, resetsAt: at + hour, windowMinutes: 10_080 },
  };
  try {
    setCachedRateLimits("codex", "default", errorRateLimits("codex", "network error", limits));
    expect(windowRouting("/project", at).stateOf("codex").unknown).toBe(true);
    setCachedRateLimits("codex", "default", { ...limits, weekly: { ...limits.weekly, usedPercent: 100 } });
    expect(windowRouting("/project", at).quotaUntil("codex")).toBe(at + hour);
    expect(windowRouting("/project", at + hour).quotaUntil("codex")).toBeUndefined();
  } finally {
    clearCachedRateLimits();
  }
});

it("keeps stale timed blocks in the window and engine until reset", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const reset = now + 3 * hour;
  localStorage.setItem("monocode.smoke.cursorUsage", JSON.stringify({
    planUsage: { autoPercentUsed: 100 }, billingCycleEnd: reset,
  }));
  setHarnessUsageFetchers({ grok: async () => JSON.stringify({
    limits: [{ usedPercent: 100, resetsAt: reset }, { usedPercent: 100 }],
  }) });
  try {
    await loadCursorUsage();
    await loadHarnessUsage("grok", true);
    for (const at of [now + 2 * hour, reset]) {
      const live = windowRouting("/p", at);
      const snapshot = buildQuotaSnapshot(at);
      for (const h of ["cursor", "grok"] as const) {
        expect(live.stateOf(h)).toEqual(snapshotRouting(snapshot, at).stateOf(h));
        expect(live.quotaUntil(h)).toBe(at < reset ? reset : undefined);
        expect(snapshotQuotaUntil(snapshot, h, undefined, at)).toBe(live.quotaUntil(h));
      }
    }
  } finally {
    vi.useRealTimers();
    clearCursorUsageCache();
    localStorage.clear();
  }
});

it("keeps successful Cursor and pool readings through a failed refresh at their original age", async () => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  const harnesses = ["antigravity", "grok", "opencode"] as const;
  const seed = "monocode.smoke.cursorUsage";
  localStorage.setItem(seed, '{"planUsage":{"autoPercentUsed":70}}');
  setHarnessUsageFetchers({
    grok: async () => '{"usedPercent":70}',
    antigravity: async () => JSON.stringify({ command: { data: { groups: [
      { name: "Gemini", buckets: [{ id: "a", remaining_fraction: 0.3, window: "weekly" }] },
    ] } } }),
    opencode: async () => '{"data":{"usage":7,"limit":10}}',
  });
  try {
    await loadCursorUsage();
    for (const h of harnesses) await loadHarnessUsage(h, true);
    vi.setSystemTime(now + 30 * 60_000);
    localStorage.setItem(seed, "bad");
    await loadCursorUsage(true);
    const fail = async () => { throw new Error("offline"); };
    setHarnessUsageFetchers({ grok: fail, antigravity: fail, opencode: fail });
    for (const h of harnesses) await loadHarnessUsage(h, true);
    const live = windowRouting("/p");
    expect(live.stateOf("cursor").reserve).toBe(true);
    for (const h of ["cursor", ...harnesses] as const) {
      expect(live.meters[h]?.[0]).toMatchObject({ updatedAt: now, usedPercent: 70 });
      expect(windowRouting("/p", now + hour + 1).stateOf(h).unknown).toBe(true);
    }
  } finally {
    vi.useRealTimers();
    clearCursorUsageCache();
    localStorage.clear();
  }
});

it("keeps Cursor in reserve when API is full but Auto still has room", async () => {
  const at = Date.now();
  localStorage.setItem("monocode.smoke.cursorUsage", '{"planUsage":{"autoPercentUsed":60,"apiPercentUsed":100}}');
  try {
    await loadCursorUsage();
    const routing = windowRouting("/project", at);
    const snapshot = { v: 1 as const, savedAt: at, meters: routing.meters, until: {}, pools: {} };
    for (const usage of [routing, snapshotRouting(snapshot, at)]) {
      expect(usage.stateOf("cursor")).toMatchObject({ reserve: true, left: 0 });
      const result = pickForRole([{ harness: "cursor", model: "a", weight: 80 }], {
        client: false, installed: [{ harness: "cursor", models: [{ id: "a" }] }],
        quotaUntil: (h) => harnessQuotaUntil(h, at), routing: usage,
      });
      expect(result.pick).toBeUndefined();
      expect(result.skipped[0].reason).toBe("reserve");
    }
  } finally {
    clearCursorUsageCache();
    localStorage.clear();
  }
});

it("picks from the window caches in under 50 ms", () => {
  localStorage.setItem("monocode.smoke.accounts", JSON.stringify({
    "claude:default": { plan: "Ultra", usedPercent: 57, windowMinutes: 10_080, resetsAt: "+14h" },
  }));
  try {
    const start = performance.now();
    const result = pickForRole([
      { harness: "codex", model: "a", weight: 90 }, { harness: "claude", model: "b", weight: 50 },
    ], {
      client: false,
      installed: [{ harness: "codex", models: [{ id: "a" }] }, { harness: "claude", models: [{ id: "b" }] }],
      quotaUntil: (h) => harnessQuotaUntil(h, now), routing: windowRouting("/project", now),
    });
    const elapsed = performance.now() - start;
    expect(result.why).toBe("Claude first: 43% left, resets in 14h");
    expect(elapsed).toBeLessThan(50);
  } finally {
    localStorage.clear();
  }
});

describe("usage pool windows", () => {
  it("never treats a lone short or unlabelled bucket as a long window", () => {
    for (const pool of [short, { ...short, label: "Plan", resetsAt: now + 30 * hour }]) {
      const [meter] = poolReadings([pool], now, now);
      expect(meterState(meter, undefined, DEFAULT_ROUTING, now).burn).toBe(false);
    }
  });

  it("uses known lengths and the latest reset per group with the tightest headroom", () => {
    const meters = poolReadings([
      { ...short, label: "Plan", usedPercent: 15, resetsAt: now + 30 * hour },
      short,
      { ...short, group: "Claude and GPT", label: "Weekly" },
    ], now, now);
    expect(meters[0]).toMatchObject({ id: "Plan", usedPercent: 15, windowMinutes: 10_080, headroom: 27 });
    expect(meters[1]).toMatchObject({ id: "Claude and GPT", windowMinutes: 10_080 });
    expect(meterState(meters[1], undefined, DEFAULT_ROUTING, now).burn).toBe(true);
  });

  it("keeps a reading's window length as the reset comes closer", () => {
    const pools = [{ ...short, label: "Plan", usedPercent: 15, resetsAt: now + 24.5 * hour }, short];
    const later = now + 0.75 * hour;
    for (const at of [now, later]) {
      const [meter] = poolReadings(pools, now, at);
      expect(meter.windowMinutes).toBe(10_080);
      expect(meterState(meter, undefined, DEFAULT_ROUTING, at).burn).toBe(true);
    }
  });
});

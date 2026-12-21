import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { engineQuotaUntil, engineModelUsage } from "./orchestration";
import { parseRoutingSettings } from "../src/features/orchestration/model/routingPolicy";
import { windowRouting } from "../src/features/providers/model/routingMeters";
import { buildQuotaSnapshot, resetQuotaSnapshotSync } from "../src/features/providers/model/harnessQuotaWriter";
import { clearCursorUsageCache, loadCursorUsage } from "../src/features/providers/model/cursorUsage";

describe("slot 11c: engine quota skips", () => {
  it("never treats a partial weekly window as an exhausted session's reset", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    try {
      const now = Date.now();
      const old = now - 2 * 3_600_000;
      writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, until: { claude: null }, untilAt: { claude: old },
        meters: { claude: [{ id: "default", headroom: 0, usedPercent: 40, updatedAt: old,
          resetsAt: now + 3_600_000, windowMinutes: 10_080 }] },
      }));
      expect(engineModelUsage(join(dir, "operator-policy.json")).quotaUntil?.("claude")).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("allows only Auto to move a healthy review or worker login for burn", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    const now = Date.now();
    const work = { id: "work", headroom: 60, usedPercent: 40, updatedAt: now,
      resetsAt: now + 3_600_000, windowMinutes: 10_080 };
    const main = { ...work, id: "default", resetsAt: null };
    try {
      for (const auto of [undefined, false, true]) {
        const usage = (changes = {}) => {
          writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
            v: 1, savedAt: now, auto: { claude: auto }, meters: { claude: [{ ...main, ...changes }, work] },
          }));
          return engineModelUsage(join(dir, "operator-policy.json"));
        };
        const healthy = usage();
        expect(healthy.accountFor("claude")).toBe(auto ? "work" : undefined);
        expect(healthy.accountFor("claude", "default")).toBe(auto ? "work" : "default");
        expect(healthy.routing.stateOf("claude").burn).toBe(!!auto);
        // Off a login that is out: only Auto may do that too. Off, the run stays where it was put.
        expect(usage({ blocked: true }).accountFor("claude", "default")).toBe(auto ? "work" : "default");
        expect(usage({ headroom: 0 }).accountFor("claude", "default")).toBe(auto ? "work" : "default");
        expect(usage({ headroom: 0, updatedAt: now - 2 * 3_600_000 }).accountFor("claude"))
          .toBe(auto ? "work" : undefined);
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("agrees with the window on stale Cursor exhaustion through reset", async () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    const now = Date.now();
    const reset = now + 3 * 3_600_000;
    vi.useFakeTimers();
    vi.setSystemTime(now);
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => key === "monocode.smoke.cursorUsage"
        ? JSON.stringify({ planUsage: { autoPercentUsed: 100 }, billingCycleEnd: reset }) : null,
    });
    try {
      await loadCursorUsage();
      vi.setSystemTime(now + 2 * 3_600_000);
      writeFileSync(join(dir, "harness-quota.json"), JSON.stringify(buildQuotaSnapshot()));
      for (const at of [Date.now(), reset]) {
        vi.setSystemTime(at);
        const live = windowRouting("/p");
        const engine = engineModelUsage(join(dir, "operator-policy.json"), "/p");
        expect(engine.routing.stateOf("cursor")).toEqual(live.stateOf("cursor"));
        expect(engine.quotaUntil?.("cursor")).toBe(at < reset ? reset : undefined);
        expect(live.quotaUntil("cursor")).toBe(engine.quotaUntil?.("cursor"));
      }
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      clearCursorUsageCache();
      resetQuotaSnapshotSync();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("keeps Cursor in reserve from a snapshot the window stopped writing, until the reset", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    try {
      const now = Date.now();
      const hour = 3_600_000;
      const write = (usedPercent: number, resetsAt: number) => writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now - 3 * hour, until: { claude: now + hour },
        meters: {
          cursor: [{ id: "cursor", usedPercent, headroom: 100 - usedPercent, updatedAt: now - 4 * hour,
            resetsAt, windowMinutes: 43_200 }],
          claude: [{ id: "default", usedPercent: 40, headroom: 60, updatedAt: now - 4 * hour,
            resetsAt: now + 5 * hour, windowMinutes: 10_080 }],
        },
      }));
      const policy = join(dir, "operator-policy.json");
      write(80, now + 240 * hour);
      const usage = engineModelUsage(policy);
      expect(usage.routing.stateOf("cursor")).toMatchObject({ reserve: true, unknown: false, left: 20 });
      // Everything else in an old snapshot still says nothing.
      expect(usage.routing.stateOf("claude")).toMatchObject({ unknown: true, burn: false });
      expect(usage.quotaUntil?.("claude")).toBeUndefined();
      write(30, now + 240 * hour);
      expect(engineModelUsage(policy).routing.stateOf("cursor")).toMatchObject({ reserve: false, unknown: true });
      write(80, now - 1);
      expect(engineModelUsage(policy).routing.stateOf("cursor")).toMatchObject({ reserve: false, unknown: true });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("uses Operator defaults when a snapshot disables Cursor reserve", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    try {
      const now = Date.now();
      writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, routing: { reserve: {} },
        meters: { cursor: [{ id: "cursor", usedPercent: 60, headroom: 40, updatedAt: now,
          resetsAt: now + 3_600_000, windowMinutes: 43_200 }] },
      }));
      const policy = join(dir, "operator-policy.json");
      expect(engineModelUsage(policy).routing.stateOf("cursor").reserve).toBe(true);
      expect(engineModelUsage(policy, "/p", parseRoutingSettings({ reserve: {} })).routing.stateOf("cursor").reserve).toBe(false);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads routing and meters together with the quota table", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-routing-"));
    try {
      const now = Date.now();
      writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: now, routing: { reserve: { cursor: { keep: 70 } } },
        meters: { cursor: [{ id: "cursor", usedPercent: 35, headroom: 65, updatedAt: now,
          resetsAt: now + 3_600_000, windowMinutes: 43_200 }] },
      }));
      const usage = engineModelUsage(join(dir, "operator-policy.json"), "/p",
        parseRoutingSettings({ reserve: { cursor: { keep: 70 } } }));
      expect(usage.routing.stateOf("cursor")).toMatchObject({ reserve: true, burn: false });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("reads the window's snapshot beside the Operator policy", () => {
    const dir = mkdtempSync(join(tmpdir(), "monocode-quota-"));
    try {
      const policy = join(dir, "operator-policy.json");
      expect(engineQuotaUntil(policy)).toBeUndefined();
      const until = Date.now() + 60_000;
      writeFileSync(join(dir, "harness-quota.json"), JSON.stringify({
        v: 1, savedAt: Date.now(), until: { codex: until },
        pools: { antigravity: [{ group: "Claude and GPT", usedPercent: 100, resetsAt: until }, { group: "Gemini", usedPercent: 20, resetsAt: null }] },
      }));
      const quota = engineQuotaUntil(policy)!;
      expect(quota("codex")).toBe(until);
      expect(quota("claude")).toBeUndefined();
      expect(quota("antigravity", "antigravity:claude-opus-5-5-high")).toBe(until);
      expect(quota("antigravity", "antigravity:gemini-4-neon-high")).toBeUndefined();
      expect(engineQuotaUntil(undefined)).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

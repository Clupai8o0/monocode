// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.resetModules();
});

describe("slot 11c: quota writer readings", () => {
  it("writes muted health rows on change without duplicate emails or issue details", async () => {
    vi.useFakeTimers();
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { muteIssue, recheckHealth } = await import("../../accountHealth/model/healthStore");
    const { saveProviderAccount } = await import("./providerAccounts");
    saveProviderAccount({ provider: "claude", id: "work", label: "Work" });
    localStorage.setItem("monocode.smoke.accounts", JSON.stringify({
      "claude:default": { email: "same@example.org" }, "claude:work": { email: "same@example.org" },
      "codex:default": { signedOut: true },
    }));
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(async (text) => void saved.push(text), async () => null, () => {});
    try {
      const rows = await recheckHealth();
      await vi.advanceTimersByTimeAsync(1_500);
      muteIssue(rows.find((row) => row.id.startsWith("setup:duplicate:"))!.id, true);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(saved).toHaveLength(2);
      expect(saved.join("")).not.toContain("same@example.org");
      const health = JSON.parse(saved[1]).health;
      expect(health[0]).toMatchObject({ kind: "signedOut", harness: "codex" });
      expect(health[1]).toMatchObject({ muted: true, id: expect.stringMatching(/^setup:duplicate:claude:/) });
      expect(health[1]).not.toHaveProperty("detail");
      expect(health[1]).not.toHaveProperty("fix");
      expect(health[1].id).toBe(JSON.parse(saved[0]).health[1].id);
    } finally {
      stop();
      localStorage.clear();
    }
  });

  it("says nothing about account health until this window has checked, and keeps the last snapshot's word", async () => {
    vi.useFakeTimers();
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const saved: string[] = [];
    const save = async (text: string) => void saved.push(text);
    let stop = startQuotaSnapshotSync(save, async () => null, () => {});
    try {
      await vi.advanceTimersByTimeAsync(1_500);
      expect(saved).toHaveLength(1);
      expect(JSON.parse(saved[0])).not.toHaveProperty("health");
      expect(JSON.parse(saved[0])).not.toHaveProperty("signIns");
      stop();
      const row = { id: "signedOut:codex:default", kind: "signedOut", severity: 2, harness: "codex", accountId: "default", title: "Codex is signed out" };
      const signIn = { harness: "codex", accountId: "default", signIn: "out" };
      const old = JSON.stringify({ v: 1, savedAt: Date.now(), until: {}, pools: {}, health: [row], signIns: [signIn] });
      stop = startQuotaSnapshotSync(save, async () => old, () => {});
      await vi.advanceTimersByTimeAsync(1_500);
      expect(saved).toHaveLength(2);
      expect(JSON.parse(saved[1]).health).toEqual([row]);
      expect(JSON.parse(saved[1]).signIns).toEqual([signIn]);
    } finally {
      stop();
      localStorage.clear();
    }
  });

  it("reports two consecutive save failures and clears them on the next success", async () => {
    vi.useFakeTimers();
    const { startQuotaSnapshotSync, snapshotError } = await import("./harnessQuotaWriter");
    const { setAutoAccount } = await import("./autoAccount");
    const save = vi.fn().mockRejectedValueOnce("failed").mockRejectedValueOnce(new Error("disk full")).mockResolvedValue(null);
    const stop = startQuotaSnapshotSync(save, async () => null, () => {});
    try {
      await vi.advanceTimersByTimeAsync(1_500);
      expect(snapshotError()).toBeUndefined();
      setAutoAccount("codex", false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(snapshotError()).toBe("disk full");
      setAutoAccount("codex", true);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(snapshotError()).toBeUndefined();
    } finally {
      stop();
      localStorage.clear();
    }
  });

  it("syncs Auto toggles per provider and ignores malformed flags", async () => {
    vi.useFakeTimers();
    const { setAutoAccount } = await import("./autoAccount");
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { parseQuotaSnapshot } = await import("./harnessQuotaSnapshot");
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(async (text) => void saved.push(text), async () => null);
    try {
      await vi.advanceTimersByTimeAsync(1_500);
      expect(parseQuotaSnapshot(saved[0])?.auto).toEqual({ claude: true, codex: true });
      setAutoAccount("claude", false);
      await vi.advanceTimersByTimeAsync(1_500);
      expect(parseQuotaSnapshot(saved[1])?.auto).toEqual({ claude: false, codex: true });
      const bad = { v: 1, savedAt: Date.now(), auto: { codex: "true", claude: false, unknown: true } };
      expect(parseQuotaSnapshot(JSON.stringify(bad))?.auto).toEqual({ claude: false });
    } finally {
      stop();
      localStorage.clear();
    }
  });

  it("does not carry future meters into a fresh snapshot", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const { startQuotaSnapshotSync, buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const future = { id: "cursor", usedPercent: 62, headroom: 38, updatedAt: now + 600_000,
      resetsAt: now + 3_600_000, windowMinutes: 43_200 };
    const old = { v: 1, savedAt: now, meters: { cursor: [future] } };
    const stop = startQuotaSnapshotSync(async () => undefined, async () => JSON.stringify(old));
    try {
      await vi.advanceTimersByTimeAsync(1_500);
      expect(buildQuotaSnapshot().meters?.cursor ?? []).toEqual([]);
    } finally {
      stop();
    }
  });

  it("carries an old Cursor reading past its share into a new window, and asks for a fresh one", async () => {
    vi.useFakeTimers();
    const now = Date.now();
    const hour = 3_600_000;
    const { startQuotaSnapshotSync, buildQuotaSnapshot, resetQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { windowRouting } = await import("./routingMeters");
    const cursor = (usedPercent: number) => ({ id: "cursor", usedPercent, headroom: 100 - usedPercent,
      updatedAt: now - 5 * hour, resetsAt: now + 240 * hour, windowMinutes: 43_200 });
    for (const [used, kept] of [[80, 1], [30, 0]] as const) {
      resetQuotaSnapshotSync();
      const old = { v: 1, savedAt: now - 4 * hour, until: { claude: now + hour }, meters: { cursor: [cursor(used)] } };
      const refresh = vi.fn();
      const stop = startQuotaSnapshotSync(async () => undefined, async () => JSON.stringify(old), refresh);
      try {
        await vi.advanceTimersByTimeAsync(1_500);
        const snapshot = buildQuotaSnapshot();
        expect(snapshot.meters?.cursor ?? []).toHaveLength(kept);
        // The window's own picks hold Cursor back from that reading too, before any new one arrives.
        const state = windowRouting("/p", Date.now()).stateOf("cursor");
        expect([state.reserve, state.unknown]).toEqual(kept ? [true, false] : [false, true]);
        // Nothing else from a snapshot that old comes along.
        expect(snapshot.until.claude).toBeUndefined();
        expect(refresh).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(20 * 60_000);
        expect(refresh).toHaveBeenCalledTimes(2);
      } finally {
        stop();
      }
    }
  });

  it("blocks a client-only login in the shared file and exposes it only inside its folder", async () => {
    const { buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const { parseQuotaSnapshot, snapshotRouting } = await import("./harnessQuotaSnapshot");
    const { saveProviderAccount } = await import("./providerAccounts");
    saveProviderAccount({ id: "meter-client", provider: "codex", label: "codex-3" });
    const now = Date.now();
    localStorage.setItem("monocode.smoke.accounts", JSON.stringify({
      "codex:meter-client": { usedPercent: 40, windowMinutes: 10_080, resetsAt: "+14h" },
    }));
    try {
      const snapshot = parseQuotaSnapshot(JSON.stringify(buildQuotaSnapshot(now)));
      expect(snapshot?.meters?.codex?.find((m) => m.id === "meter-client")?.blocked).toBe(true);
      expect(snapshotRouting(snapshot, now, "/other").stateOf("codex").burn).toBe(false);
      const project = "/Users/test/Documents/projects/upwork/panoptic";
      expect(snapshotRouting(snapshot, now, project).stateOf("codex").burn).toBe(true);
    } finally {
      localStorage.clear();
    }
  });

  it("reopens a login after a short limit even if another login was available all along", async () => {
    const { buildQuotaSnapshot } = await import("./harnessQuotaWriter");
    const { parseQuotaSnapshot, snapshotRouting } = await import("./harnessQuotaSnapshot");
    const { saveProviderAccount } = await import("./providerAccounts");
    const { idleRateLimits } = await import("./rateLimits");
    const { setCachedRateLimits } = await import("./rateLimitsCache");
    const now = Date.now();
    saveProviderAccount({ id: "work", provider: "codex", label: "Work" });
    setCachedRateLimits("codex", "default", {
      ...idleRateLimits("codex"), status: "ok", updatedAt: now,
      weekly: { usedPercent: 60, windowMinutes: 10_080, resetsAt: now + 14 * 3_600_000 },
      session: { usedPercent: 100, windowMinutes: 300, resetsAt: now + 60_000 },
    });
    try {
      const snapshot = parseQuotaSnapshot(JSON.stringify(buildQuotaSnapshot(now)));
      expect(snapshotRouting(snapshot, now).stateOf("codex").burn).toBe(false);
      expect(snapshotRouting(snapshot, now + 61_000).stateOf("codex").burn).toBe(true);
    } finally {
      localStorage.clear();
    }
  });

  it("writes long windows, the fullest Cursor bar and live settings as they change", async () => {
    vi.useFakeTimers();
    const now = 1_800_000_000_000;
    vi.setSystemTime(now);
    const { startQuotaSnapshotSync } = await import("./harnessQuotaWriter");
    const { loadCursorUsage } = await import("./cursorUsage");
    const { setCachedRateLimits } = await import("./rateLimitsCache");
    const { idleRateLimits } = await import("./rateLimits");
    const { saveOperatorPolicy, cachedRoutingSettings } = await import("../../agent-app/data/operatorPolicyStore");
    const saved: string[] = [];
    const stop = startQuotaSnapshotSync(async (text) => void saved.push(text), async () => null);
    try {
      localStorage.setItem("monocode.smoke.cursorUsage", '{"planUsage":{"autoPercentUsed":20,"apiPercentUsed":62}}');
      await loadCursorUsage();
      const weekly = { usedPercent: 57, resetsAt: now + 14 * 3_600_000, windowMinutes: 10_080 };
      setCachedRateLimits("codex", "default", {
        ...idleRateLimits("codex"), updatedAt: now, status: "ok", weekly,
        monthly: { ...weekly, usedPercent: 78, windowMinutes: 43_200 },
      });
      await vi.advanceTimersByTimeAsync(1_500);
      const first = JSON.parse(saved[0]);
      expect(first.meters.codex[0]).toMatchObject({ ...weekly, headroom: 22 });
      expect(first.meters.cursor[0]).toMatchObject({ usedPercent: 62, windowMinutes: 43_200 });
      expect(first.routing.reserve.cursor.keep).toBe(50);
      await saveOperatorPolicy({
        version: 1, clientFolders: [], projects: {}, routing: { ...cachedRoutingSettings(), reserve: {} },
      });
      await vi.advanceTimersByTimeAsync(1_500);
      expect(JSON.parse(saved[1]).routing.reserve).toEqual({});
    } finally {
      stop();
      localStorage.clear();
    }
  });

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

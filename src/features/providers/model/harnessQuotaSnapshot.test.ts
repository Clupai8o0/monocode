import { describe, expect, it } from "vitest";
import {
  parseQuotaSnapshot,
  poolsQuotaUntil,
  snapshotQuotaUntil,
  snapshotRouting,
  type QuotaPool,
} from "./harnessQuotaSnapshot";

const NOW = 1_000_000;
const PANOPTIC = "/Users/test/Documents/projects/upwork/panoptic-app";

describe("usage routing snapshot", () => {
  it("distinguishes older snapshots from empty health and drops invalid rows", () => {
    const parse = (health?: unknown) => parseQuotaSnapshot(JSON.stringify({ v: 1, savedAt: NOW, health }));
    expect(parse()).not.toHaveProperty("health");
    expect(parse([])?.health).toEqual([]);
    const row = {
      id: "expiring:claude:default", harness: "claude", accountId: "default", title: "Ends soon",
      kind: "expiring", severity: 1, until: NOW + 5000, muted: true,
    };
    const parsed = parse([
      { ...row, detail: "private" }, null, { ...row, severity: 3 }, { ...row, kind: "new" },
      { ...row, harness: "other" }, { ...row, until: "bad" }, { ...row, muted: "no" }, {},
    ]);
    expect(parsed?.health).toEqual([row]);
    expect(snapshotRouting(parsed, NOW).health).toEqual([row]);
  });

  const meter = {
    id: "default", plan: "Ultra", usedPercent: 57, resetsAt: NOW + 14 * 3_600_000,
    headroom: 43, updatedAt: NOW, windowMinutes: 10_080,
  };
  it("rejects impossible timestamps and accepts exactly five minutes ahead", () => {
    const raw = {
      v: 1, savedAt: NOW + 300_000, until: { claude: NOW + 60_000 },
      meters: { claude: [meter, { ...meter, updatedAt: 1e300 }, { ...meter, resetsAt: 1e300 }] },
    };
    const edge = parseQuotaSnapshot(JSON.stringify(raw));
    expect(edge?.meters?.claude).toEqual([meter]);
    expect(snapshotRouting(edge, NOW).stateOf("claude").burn).toBe(true);
    expect(parseQuotaSnapshot('{"v":1,"savedAt":1e999}')).toBeNull();
  });

  it("rejects a future snapshot even when its meters have valid times", () => {
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW + 300_001, until: { claude: NOW + 60_000 }, meters: { claude: [meter] },
    }));
    expect(snapshotRouting(snapshot, NOW).stateOf("claude").unknown).toBe(true);
    expect(snapshotQuotaUntil(snapshot, "claude", undefined, NOW)).toBeUndefined();
  });

  it("releases short-window exhaustion and uses current policy over a stale snapshot", () => {
    const reset = NOW + 60_000;
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, until: { codex: reset }, routing: { reserve: {} },
      meters: { codex: [{ ...meter, headroom: 0 }] },
    }));
    expect(snapshotRouting(snapshot, NOW).stateOf("codex").burn).toBe(false);
    expect(snapshotRouting(snapshot, reset).stateOf("codex").burn).toBe(true);
    expect(snapshotRouting(snapshot, NOW + 3_600_001).settings.reserve.cursor?.keep).toBe(50);
  });

  it("reopens a pool group once its short window resets between writes", () => {
    const reset = NOW + 60_000;
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW,
      meters: { grok: [{ ...meter, id: "Plan", headroom: 0 }] },
      pools: { grok: [
        { group: "Plan", usedPercent: 100, resetsAt: reset },
        { group: "Plan", usedPercent: meter.usedPercent, resetsAt: meter.resetsAt },
      ] },
    }));
    expect(snapshotRouting(snapshot, NOW).stateOf("grok").burn).toBe(false);
    expect(snapshotRouting(snapshot, reset).stateOf("grok").burn).toBe(true);
  });

  it("keeps an old timed block scoped to the exhausted pool group", () => {
    const old = NOW - 2 * 3_600_000;
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, pools: { antigravity: [
        { updatedAt: old, group: "Gemini", usedPercent: 30, resetsAt: NOW + 120_000 },
        { updatedAt: old, group: "Claude and GPT", usedPercent: 100, resetsAt: NOW + 60_000 },
      ] },
    }));
    expect(snapshotQuotaUntil(snapshot, "antigravity", "claude", NOW)).toBe(NOW + 60_000);
    expect(snapshotQuotaUntil(snapshot, "antigravity", "gemini", NOW)).toBeUndefined();
    expect(snapshotQuotaUntil(snapshot, "antigravity", undefined, NOW)).toBeUndefined();
  });

  it("keeps the highest usable pace when Auto selects a different login for burn", () => {
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, auto: { claude: true }, meters: { claude: [
        { ...meter, usedPercent: 80, headroom: 20, resetsAt: NOW + 35 * 3_600_000 },
        { ...meter, id: "work", usedPercent: 10, resetsAt: NOW + 40 * 3_600_000 },
      ] },
    }));
    expect(snapshotRouting(snapshot, NOW).stateOf("claude")).toMatchObject({ burn: true, left: 20, pace: 2 });
  });

  it("keeps version 1, drops malformed meters and ignores expired readings", () => {
    const old = { v: 1, savedAt: NOW, until: {}, pools: {} };
    expect(parseQuotaSnapshot(JSON.stringify(old))).toEqual(old);
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      ...old, routing: { pace: false, reserve: {} },
      meters: { claude: [meter, null, { ...meter, updatedAt: "bad" }], bad: [meter] },
    }));
    expect(snapshot?.meters).toEqual({ claude: [meter] });
    expect(snapshot?.routing).toMatchObject({ pace: false, reserve: {} });
    expect(snapshotRouting(snapshot, NOW, undefined, snapshot?.routing).stateOf("claude")).toMatchObject({ burn: true, pace: 1 });
    const later = NOW + 3_600_001;
    expect(snapshotRouting({ ...snapshot!, savedAt: later }, later).stateOf("claude").unknown).toBe(true);
    expect(snapshotRouting(snapshot, later).stateOf("claude").unknown).toBe(true);
  });

  it("keeps the client login and model pools in their own scope", () => {
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, auto: { codex: true }, meters: {
        codex: [{ ...meter, id: "meter-3" }],
        antigravity: [{ ...meter, id: "Claude and GPT" }],
        opencode: [{ ...meter, id: "OpenRouter" }],
      },
    }));
    const { stateOf } = snapshotRouting(snapshot, NOW, "/other");
    expect(stateOf("codex").burn).toBe(false);
    expect(snapshotRouting(snapshot, NOW, PANOPTIC).stateOf("codex").burn).toBe(true);
    expect(stateOf("antigravity", "antigravity:claude-a").burn).toBe(true);
    expect(stateOf("antigravity", "gemini-b").burn).toBe(false);
    expect(stateOf("opencode", "local/m").burn).toBe(false);
  });
});
const agy: QuotaPool[] = [
  { group: "Gemini", usedPercent: 40, resetsAt: NOW + 10 },
  { group: "Gemini", usedPercent: 77, resetsAt: NOW + 20 },
  { group: "Claude and GPT", usedPercent: 100, resetsAt: NOW + 5_000 },
];

describe("slot 11c: pool quota", () => {
  it("skips Antigravity's Claude models when that pool is out and keeps Gemini", () => {
    expect(poolsQuotaUntil("antigravity", agy, NOW, "claude-opus-5-5-high")).toBe(NOW + 5_000);
    expect(poolsQuotaUntil("antigravity", agy, NOW, "antigravity:gpt-oss-high")).toBe(NOW + 5_000);
    expect(poolsQuotaUntil("antigravity", agy, NOW, "gemini-4-neon-high")).toBeUndefined();
    // No model: out only when every group is out.
    expect(poolsQuotaUntil("antigravity", agy, NOW)).toBeUndefined();
  });

  it("is out until the latest reset of the exhausted pools, null when unknown", () => {
    const pools: QuotaPool[] = [
      { group: "Plan", usedPercent: 100, resetsAt: NOW + 100 },
      { group: "Plan", usedPercent: 100, resetsAt: NOW + 900 },
    ];
    expect(poolsQuotaUntil("grok", pools, NOW)).toBe(NOW + 900);
    expect(poolsQuotaUntil("grok", [{ group: "Plan", usedPercent: 100, resetsAt: null }], NOW)).toBeNull();
    expect(poolsQuotaUntil("grok", [{ group: "Plan", usedPercent: 100, resetsAt: NOW - 1 }], NOW)).toBeUndefined();
    expect(poolsQuotaUntil("grok", [], NOW)).toBeUndefined();
  });

  it("reads the window's snapshot in the engine and ignores a stale one", () => {
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, until: { codex: NOW + 60_000, claude: null }, pools: { antigravity: agy },
    }));
    expect(snapshotQuotaUntil(snapshot, "codex", "codex:gpt-6.1-sol", NOW)).toBe(NOW + 60_000);
    expect(snapshotQuotaUntil(snapshot, "claude", undefined, NOW)).toBeNull();
    expect(snapshotQuotaUntil(snapshot, "cursor", undefined, NOW)).toBeUndefined();
    expect(snapshotQuotaUntil(snapshot, "antigravity", "antigravity:claude-opus-5-5-high", NOW)).toBe(NOW + 5_000);
    expect(snapshotQuotaUntil(snapshot, "antigravity", "antigravity:gemini-4-neon-high", NOW)).toBeUndefined();
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW + 2 * 3_600_000)).toBeUndefined();
    expect(parseQuotaSnapshot("nope")).toBeNull();
    expect(parseQuotaSnapshot(JSON.stringify({ v: 2, savedAt: 1 }))).toBeNull();
  });
});

describe("slot 11c review fixes", () => {
  it("with no model, the harness is back when the first group is back", () => {
    const pools: QuotaPool[] = [
      { group: "Gemini", usedPercent: 100, resetsAt: NOW + 60_000 },
      { group: "Claude and GPT", usedPercent: 100, resetsAt: null },
    ];
    expect(poolsQuotaUntil("antigravity", pools, NOW)).toBe(NOW + 60_000);
  });

  it("OpenRouter credits only block OpenCode's openrouter/ models", () => {
    const pools: QuotaPool[] = [{ group: "OpenRouter", usedPercent: 100, resetsAt: null }];
    expect(poolsQuotaUntil("opencode", pools, NOW, "anthropic/claude-sonnet-5-5")).toBeUndefined();
    expect(poolsQuotaUntil("opencode", pools, NOW, "openrouter/z-ai/glm-5.4")).toBeNull();
  });

  it("a Panoptic run reads the Panoptic table", () => {
    const snapshot = parseQuotaSnapshot(JSON.stringify({
      v: 1, savedAt: NOW, until: { codex: NOW + 5_000 }, pools: {}, panopticUntil: {},
    }));
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, PANOPTIC)).toBeUndefined();
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, "/x/panoptic-app")).toBe(NOW + 5_000);
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, PANOPTIC + "/../other")).toBe(NOW + 5_000);
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, "/x/other")).toBe(NOW + 5_000);
  });
});

describe("slot 11c: snapshot hardening", () => {
  it("drops bad pool entries", () => {
    const snapshot = parseQuotaSnapshot(
      JSON.stringify({ v: 1, savedAt: NOW, pools: { grok: [null], antigravity: [agy[0], 3, { group: 1 }] } }),
    );
    expect(snapshot?.pools.grok).toBeUndefined();
    expect(snapshot?.pools.antigravity).toEqual([agy[0]]);
    expect(snapshotQuotaUntil(snapshot, "grok", undefined, NOW)).toBeUndefined();
  });

  it("expires each reading by its own age, whatever the heartbeat says", () => {
    const old = NOW - 61 * 60_000;
    const snapshot = parseQuotaSnapshot(
      JSON.stringify({
        v: 1,
        savedAt: NOW,
        pools: { grok: [{ group: "Plan", usedPercent: 100, resetsAt: null, updatedAt: old }] },
      }),
    );
    expect(snapshotQuotaUntil(snapshot, "grok", undefined, NOW)).toBeUndefined();
  });

  it("expires a whole-harness reading by its own age", () => {
    const old = NOW - 61 * 60_000;
    const snapshot = parseQuotaSnapshot(
      JSON.stringify({ v: 1, savedAt: NOW, until: { codex: null }, untilAt: { codex: old }, pools: {} }),
    );
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW)).toBeUndefined();
    const fresh = parseQuotaSnapshot(
      JSON.stringify({ v: 1, savedAt: NOW, until: { codex: null }, untilAt: { codex: NOW - 1000 }, pools: {} }),
    );
    expect(snapshotQuotaUntil(fresh, "codex", undefined, NOW)).toBeNull();
  });

  it("expires a Panoptic reading by the Panoptic table's own age", () => {
    const old = NOW - 61 * 60_000;
    const snapshot = parseQuotaSnapshot(
      JSON.stringify({
        v: 1, savedAt: NOW, pools: {},
        until: { codex: null }, untilAt: { codex: NOW },
        panopticUntil: { codex: null }, panopticUntilAt: { codex: old },
      }),
    );
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, PANOPTIC)).toBeUndefined();
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, "/x/other")).toBeNull();
  });

  it("expires a Panoptic reading in an older snapshot that has no panopticUntilAt", () => {
    const old = NOW - 70 * 60_000;
    const snapshot = parseQuotaSnapshot(
      JSON.stringify({
        v: 1, savedAt: NOW, pools: {},
        until: { codex: null }, untilAt: { codex: old },
        panopticUntil: { codex: null },
      }),
    );
    expect(snapshotQuotaUntil(snapshot, "codex", undefined, NOW, PANOPTIC)).toBeUndefined();
  });
});

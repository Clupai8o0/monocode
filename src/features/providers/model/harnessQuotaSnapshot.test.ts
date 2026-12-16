import { describe, expect, it } from "vitest";
import {
  parseQuotaSnapshot,
  poolsQuotaUntil,
  snapshotQuotaUntil,
  type QuotaPool,
} from "./harnessQuotaSnapshot";

const NOW = 1_000_000;
const PANOPTIC = "/Users/test/Documents/projects/upwork/panoptic-app";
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

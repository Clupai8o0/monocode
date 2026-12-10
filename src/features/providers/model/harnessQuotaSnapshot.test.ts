import { describe, expect, it } from "vitest";
import {
  parseQuotaSnapshot,
  poolsQuotaUntil,
  snapshotQuotaUntil,
  type QuotaPool,
} from "./harnessQuotaSnapshot";

const NOW = 1_000_000;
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

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { engineQuotaUntil } from "./orchestration";

describe("slot 11c: engine quota skips", () => {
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

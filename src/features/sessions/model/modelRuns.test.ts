import { describe, expect, it } from "vitest";
import { applyModelRunOp, liveModelRuns, modelRunLabel, sessionWorking } from "./modelRuns";
import type { ModelRun } from "./session";

describe("sessionWorking", () => {
  const jobs = [{ id: "j", description: "Build", kind: "shell" as const, startedAt: 0 }];
  const modelRuns = applyModelRunOp(undefined, {
    action: "start", id: "r", route: "codex", ttlSec: 30,
  }, 0);

  it("includes a running turn", () => {
    expect(sessionWorking({ busy: true }, 0)).toBe(true);
  });

  it("includes a job left after a turn", () => {
    expect(sessionWorking({ busy: false, jobs }, 0)).toBe(true);
  });

  it("includes a live model run", () => {
    expect(sessionWorking({ modelRuns }, 29_999)).toBe(true);
  });

  it("ignores a run at its expiry even before pruning", () => {
    expect(sessionWorking({ modelRuns }, 30_000)).toBe(false);
  });

  it("excludes an idle session", () => {
    expect(sessionWorking({}, 0)).toBe(false);
    expect(sessionWorking({ jobs: [], modelRuns: [] }, 0)).toBe(false);
  });
});

describe("modelRunLabel", () => {
  it.each([
    ["codex", "Codex"],
    ["codex:gpt-6.3-astra", "GPT-6.3 Astra"],
    ["codex:gpt-6.1-sol", "GPT-6.1 Sol"],
    ["grok:grok-4.7", "Grok 4.7"],
    ["grok:grok-4.7-build-fast", "Grok 4.7 Build Fast"],
    ["agy:gemini-4-neon-high", "Gemini 4 Neon"],
    ["agy:claude-opus-5-5-high", "Claude Opus 5.5"],
    ["cursor:composer-2.5", "Composer 2.5"],
    ["cursor:auto", "Cursor"],
    ["dsh:deepseek-flash", "DeepSeek Flash"],
    ["vertex:gemini-4-neon", "Gemini 4 Neon"],
    ["opencode:openrouter/z-ai/glm-5.4", "GLM 5.4"],
    ["kimi:kimi-k3", "Kimi K3"],
    ["something-new:brand-new-2", "Brand New 2"],
    ["agy", "Antigravity"],
    ["vertex:auto", "Gemini"],
    ["opencode", "OpenCode"],
    ["dsh", "DeepSeek"],
    ["codex:gpt-6-3-astra-xhigh", "GPT-6.3 Astra"],
    ["new", "New"],
    ["", "Another model"],
    ["  ", "Another model"],
    [":::???", "Another model"],
    ["agy:---", "Another model"],
  ])("formats %j", (route, label) => {
    expect(modelRunLabel(route)).toBe(label);
  });
});

describe("model runs", () => {
  const start = { action: "start", id: "r1", route: "codex" } as const;

  it("defaults to ask for 30 minutes and refreshes everything except the start time", () => {
    const runs = applyModelRunOp(undefined, start, 1000);
    expect(runs).toEqual([
      {
        id: "r1",
        route: "codex",
        task: "ask",
        startedAt: 1000,
        expiresAt: 1_801_000,
      },
    ]);
    const updated = applyModelRunOp(
      runs,
      {
        ...start,
        route: "grok",
        task: "build",
        ttlSec: 30,
      },
      2000,
    );
    expect(updated).toEqual([
      {
        id: "r1",
        route: "grok",
        task: "build",
        startedAt: 1000,
        expiresAt: 32_000,
      },
    ]);
    expect(runs[0].route).toBe("codex");
  });

  it("ends only the named run and accepts an unknown id", () => {
    const runs = applyModelRunOp(undefined, start, 0);
    expect(applyModelRunOp(runs, { action: "end", id: "unknown" }, 1)).toEqual(
      runs,
    );
    expect(applyModelRunOp(runs, { action: "end", id: "r1" }, 1)).toEqual([]);
  });

  it("drops the oldest of 21 starts even if it was refreshed", () => {
    let runs: readonly ModelRun[] = [];
    for (let i = 1; i <= 20; i++) {
      runs = applyModelRunOp(runs, { ...start, id: `r${i}` }, i);
    }
    runs = applyModelRunOp(runs, start, 21);
    expect(runs).toHaveLength(20);
    runs = applyModelRunOp(runs, { ...start, id: "r21" }, 22);
    expect(runs).toHaveLength(20);
    expect(runs[0].id).toBe("r2");
    expect(runs[runs.length - 1].id).toBe("r21");
  });

  it("prunes at expiry on both operations and starts expired ids anew", () => {
    const runs = applyModelRunOp(undefined, { ...start, ttlSec: 30 }, 0);
    expect(liveModelRuns(runs, 29_999)).toEqual(runs);
    expect(liveModelRuns(runs, 30_000)).toEqual([]);
    expect(
      applyModelRunOp(runs, { action: "end", id: "other" }, 30_000),
    ).toEqual([]);
    expect(applyModelRunOp(runs, start, 30_000)[0].startedAt).toBe(30_000);
  });

  it("prunes without starting, ending or refreshing another run", () => {
    const runs = applyModelRunOp(undefined, { ...start, ttlSec: 30 }, 0);
    const both = applyModelRunOp(runs, { ...start, id: "r2" }, 1);
    expect(applyModelRunOp(both, { action: "prune" }, 30_000)).toEqual([both[1]]);
  });
});

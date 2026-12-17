import { describe, expect, it, vi } from "vitest";
import { runHostStep } from "./hostStep";
import type { StepContext } from "./steps";
import { parseSmokeScript } from "./validate";

function script(step: unknown) {
  return () => parseSmokeScript({ name: "t", steps: [step] });
}

describe("file and git steps", () => {
  it("parses file equals and missing", () => {
    const parsed = parseSmokeScript({
      name: "t",
      steps: [
        { do: "file", path: "{{project}}/a.txt", equals: "one\n", timeout: 100 },
        { do: "file", path: "{{worktree}}/*.txt", missing: true },
        { do: "git", args: ["branch", "--show-current"], cwd: "{{worktree}}", expect: "mc/" },
      ],
    });
    expect(parsed.steps.map((s) => s.do)).toEqual(["file", "file", "git"]);
  });

  it("rejects incomplete steps in plain words", () => {
    expect(script({ do: "file", path: "/a" })).toThrow(/equals or missing/);
    expect(script({ do: "file", path: "/a", equals: "x", missing: true })).toThrow(
      /both/,
    );
    expect(script({ do: "git", args: [], expect: "x" })).toThrow(/args/);
    expect(script({ do: "git", args: ["status"] })).toThrow(/expect/);
  });

  it("parses write steps, alone and as a measure action", () => {
    const parsed = parseSmokeScript({
      name: "t",
      steps: [
        { do: "write", path: "{{project}}/a.txt", text: "two\n" },
        { do: "write", path: "{{project}}/a.txt", delete: true },
        {
          do: "measure",
          name: "outside-edit",
          text: "three",
          action: { do: "write", path: "{{project}}/a.txt", text: "three\n" },
        },
      ],
    });
    expect(parsed.steps.map((s) => s.do)).toEqual(["write", "write", "measure"]);
    expect(script({ do: "write", path: "/a" })).toThrow(/text or delete/);
    expect(script({ do: "write", path: "/a", text: "x", delete: true })).toThrow(/both/);
  });
});

function makeCtx(replies: unknown[]): { ctx: StepContext; writes: unknown[] } {
  let time = 0;
  const writes: unknown[] = [];
  const ctx: StepContext = {
    launchedAtMs: 0,
    now: () => time,
    sleep: async (ms) => {
      time += ms;
    },
    invoke: vi.fn(async (command: string, args?: Record<string, unknown>) => {
      if (command === "smoke_write") {
        writes.push(args);
        return undefined;
      }
      return replies.length > 0 ? replies.shift() : null;
    }),
  };
  return { ctx, writes };
}

describe("runHostStep", () => {
  const step = { do: "file", path: "/a", equals: "x" } as const;

  it("sends the step and returns the runner's verdict", async () => {
    const { ctx, writes } = makeCtx([null, JSON.stringify({ ok: true })]);
    const outcome = await runHostStep(step, ctx, 1000);
    expect(outcome.ok).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it("uses a runner-compatible request id even with a sub-ms clock", async () => {
    const { ctx, writes } = makeCtx([JSON.stringify({ ok: true })]);
    ctx.now = () => 100.125;
    await runHostStep(step, ctx, 1000);
    expect(writes[0]).toMatchObject({ name: expect.stringMatching(/^host-\d+-\d+\.req\.json$/) });
  });

  it("preserves the host deadline on a routed write action", () => {
    const action = { do: "write", path: "monocode-node-step:0.action", delete: true, timeout: 20_000 };
    const parsed = script({ do: "measure", action, name: "answer", text: "done" })();
    expect(parsed.steps[0]).toMatchObject({ action });
  });

  it("surfaces a failure message", async () => {
    const { ctx } = makeCtx([JSON.stringify({ ok: false, error: "no such file" })]);
    expect(await runHostStep(step, ctx, 1000)).toMatchObject({
      ok: false,
      error: "no such file",
    });
  });

  it("explains when nothing answers", async () => {
    const { ctx } = makeCtx([]);
    const outcome = await runHostStep(step, ctx, 100);
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toMatch(/no answer from the smoke runner/);
  });
});

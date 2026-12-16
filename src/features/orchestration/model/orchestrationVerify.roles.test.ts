import { describe, expect, it, vi } from "vitest";
import { checkCompletedTask, taskCheckSummary } from "./orchestrationVerify";
import type { OrchestrationHost, RunModelRoles } from "./orchestration";
import type { OrchestrationRun, OrchestrationTask } from "./orchestrationState";

const run = { leadId: "lead", allowedHarnesses: ["claude", "codex", "cursor"] } as unknown as OrchestrationRun;
const task = {
  id: "t", sessionId: "w", title: "T", prompt: "P", harness: "codex", model: "gpt-6",
} as unknown as OrchestrationTask;

function host(roles: RunModelRoles): OrchestrationHost {
  return {
    choices: () => [
      { harness: "claude", models: [{ id: "claude:opus", name: "Opus" }] },
      { harness: "codex", models: [{ id: "gpt-6", name: "GPT" }] },
      { harness: "cursor", models: [{ id: "cursor:gpt-6", name: "GPT" }, { id: "cursor:grok-4", name: "Grok" }] },
    ],
    modelRoles: () => roles,
    taskDiff: async () => ({ diff: "+x", files: ["a"] }),
    runReview: vi.fn(async (_run, _task, reviewer) => `ok from ${reviewer.harness}/${reviewer.model}`),
  } as unknown as OrchestrationHost;
}

const go = (h: OrchestrationHost) =>
  checkCompletedTask(h, run, task, { status: "completed", text: "" }, new AbortController().signal, async () => {});

it.each(["pass", "fail", "throw"])("redacts verification data before saving and reporting a %s", async (mode) => {
  const command = "CHECK_TOKEN=fixture-command npm test";
  const output = [
    "Authorization: Bearer fixture-output",
    'AWS_SECRET_ACCESS_KEY="fixture-cloud"',
    "DATABASE_URL=fixture-data-source",
    "connecting to postgresql://user:fixture-db@localhost/app",
    "mongodb+srv://user:fixture-cluster@localhost/app",
    "result",
  ].join("\n");
  const h = host({ list: () => [], explicit: () => false, availability: { installed: [], client: false } });
  h.verifyCommand = () => command;
  let ranOriginal = false;
  h.runVerify = async (_run, _task, value) => {
    ranOriginal = value === command;
    if (mode === "throw") throw new Error(output);
    return { exitCode: mode === "pass" ? 0 : 1, output, timedOut: false, ms: 1 };
  };
  const { results, outcome } = await go(h);
  expect(ranOriginal).toBe(true);
  const summary = taskCheckSummary({ ...task, ...results });
  expect(JSON.stringify({ results, outcome, summary }).includes("fixture-")).toBe(false);
  expect(summary).toContain("npm test");
  expect(summary).toContain("result");
  expect(outcome.status).toBe(mode === "pass" ? "completed" : "failed");
});

describe("slot 8b: reviewers from the table", () => {
  it("skips the worker's own family and runs the second reviewer when set", async () => {
    const lists = {
      reviewer: [
        { harness: "cursor" as const, model: "cursor:gpt-6", weight: 99 },
        { harness: "claude" as const, model: "claude:opus", weight: 50 },
      ],
      secondReviewer: [{ harness: "cursor" as const, model: "cursor:grok-4", weight: 50 }],
    };
    const h = host({
      list: (role) => lists[role as keyof typeof lists] ?? [],
      explicit: (role) => role in lists,
      availability: { installed: [], client: false },
    });
    const { results } = await go(h);
    expect(results.review).toMatchObject({ harness: "claude", model: "claude:opus" });
    expect(results.secondReview).toMatchObject({ harness: "cursor", model: "cursor:grok-4" });
    expect(taskCheckSummary({ ...task, ...results })).toContain("Second review (cursor/cursor:grok-4)");
  });

  it("no second review when its list is not set; a quota skip is noted", async () => {
    const at = new Date(2026, 0, 1, 9, 30).getTime();
    const h = host({
      list: (role) => role === "reviewer"
        ? [{ harness: "claude", model: "claude:opus", weight: 90 }, { harness: "cursor", model: "cursor:grok-4", weight: 10 }]
        : [],
      explicit: () => false,
      availability: { installed: [], client: false, quotaUntil: (h) => (h === "claude" ? at : undefined) },
    });
    const { results } = await go(h);
    expect(results.review).toMatchObject({ harness: "cursor", model: "cursor:grok-4", note: "Claude Code skipped: out of quota until 09:30" });
    expect(results.secondReview).toBeUndefined();
  });

  it("a client project never reviews outside Claude and Codex", async () => {
    const h = host({
      list: () => [{ harness: "cursor", model: "cursor:grok-4", weight: 90 }],
      explicit: () => false,
      availability: { installed: [], client: true },
    });
    const { results } = await go(h);
    expect(results.review).toEqual({ skipped: "no different model available (Cursor skipped: client project)" });
  });
  it("runs the second reviewer when the first list has no usable model", async () => {
    const lists = {
      reviewer: [{ harness: "codex" as const, model: "gpt-6", weight: 50 }],
      secondReviewer: [{ harness: "cursor" as const, model: "cursor:grok-4", weight: 50 }],
    };
    const { results } = await go(host({
      list: (role) => lists[role as keyof typeof lists] ?? [],
      explicit: (role) => role in lists,
      availability: { installed: [], client: false },
    }));
    expect(results.review).toMatchObject({ skipped: expect.stringContaining("no different model") });
    expect(results.secondReview).toMatchObject({ harness: "cursor", model: "cursor:grok-4" });
  });
});

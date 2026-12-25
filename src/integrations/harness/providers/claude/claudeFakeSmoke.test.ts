import { afterEach, expect, it, vi } from "vitest";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ChildProcessWithoutNullStreams } from "node:child_process";
import type { AgentJob } from "../../../../features/sessions/model/session";
import type { HarnessEvent } from "../../core/types";

const wire = vi.hoisted(() => ({
  line: (_line: string) => undefined as void,
  exit: (_code?: number | null) => undefined as void,
  child: undefined as ChildProcessWithoutNullStreams | undefined,
  spawns: [] as { pid?: number; args: string[] }[],
}));
vi.mock("../../core/child", async () => {
  const { spawn } = await import("node:child_process");
  const { createInterface } = await import("node:readline");
  const { mkdir, copyFile } = await import("node:fs/promises");
  const { createHash } = await import("node:crypto");
  let workingDirectory = "";
  return {
    resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
    pidForSession: () => undefined,
    sessionIdForPid: () => undefined,
    watchChild: (
      _id: string,
      line: typeof wire.line,
      exit: typeof wire.exit,
    ) => {
      wire.line = line;
      wire.exit = exit;
    },
    unwatchChild: () => {
      wire.line = () => undefined;
      wire.exit = () => undefined;
    },
    spawnChild: async (
      _id: string,
      _path: string,
      args: string[],
      cwd: string,
      account: { id: string },
    ) => {
      workingDirectory = cwd;
      const child = spawn(
        process.execPath,
        [join(process.cwd(), "tests/fake-agent/fake-claude.mjs"), ...args],
        {
          cwd,
          env: {
            ...process.env,
            FAKE_AGENT_HOME: join(cwd, "home", account.id),
            FAKE_AGENT_LOG: join(cwd, "wire.jsonl"),
            FAKE_AGENT_SPEED: "0.005",
            FAKE_AGENT_SCENARIO: "reply",
          },
          stdio: ["pipe", "pipe", "pipe"],
        },
      );
      wire.child = child;
      wire.spawns.push({ pid: child.pid, args });
      const line = wire.line;
      const exit = wire.exit;
      createInterface({ input: child.stdout }).on("line", line);
      child.on("close", exit);
    },
    transferProviderSession: async (
      _provider: string,
      from: string | undefined,
      to: string | undefined,
      id: string,
    ) => {
      const name = `${createHash("sha256").update(id).digest("hex")}.json`;
      const target = join(workingDirectory, "home", to ?? "default", "claude");
      await mkdir(target, { recursive: true });
      await copyFile(
        join(workingDirectory, "home", from ?? "default", "claude", name),
        join(target, name),
      );
    },
    writeChild: async (_id: string, line: string) =>
      new Promise<void>((resolve, reject) => {
        wire.child!.stdin.write(`${line}\n`, (error) =>
          error ? reject(error) : resolve(),
        );
      }),
    killChild: async () => {
      const child = wire.child;
      if (child && child.exitCode === null && child.signalCode === null) {
        await new Promise<void>((resolve) => {
          child.once("close", () => resolve());
          child.kill();
        });
      }
    },
  };
});
const claude = await import("./claude");
const { claudeAdapter } = await import("./claudeAdapter");
const registry = await import("../../core/registry");
let directory: string | undefined;
afterEach(async () => {
  await claude.stopClaudeSession("smoke");
  claude.__claudeTestReset();
  registry.resetHarnessIdlePark();
  if (directory) {
    await rm(directory, { recursive: true, force: true });
  }
});
async function until(predicate: () => boolean) {
  const deadline = Date.now() + 3000;
  while (!predicate()) {
    if (Date.now() > deadline) {
      throw new Error("Fake Claude smoke timed out");
    }
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

it("keeps one real fake process, context and a job through model changes and Stop, then resumes", async () => {
  directory = await mkdtemp(join(tmpdir(), "claude-adapter-smoke-"));
  wire.spawns.length = 0;
  registry.registerHarness(claudeAdapter);
  const events: HarnessEvent[] = [];
  const wakeEvents: HarnessEvent[] = [];
  let jobs: AgentJob[] = [];
  const started = vi.fn();
  const ended = vi.fn();
  const unwatch = registry.watchHarnessSession("claude", "smoke", {
    jobs: (value) => {
      jobs = value;
    },
    turnStarted: (origin) => {
      started(origin);
      return (event) => wakeEvents.push(event);
    },
    turnEnded: ended,
  });
  const input = {
    harness: "claude" as const,
    sessionId: "smoke",
    cwd: directory,
    model: "claude:claude-sonnet-5",
    runtimeMode: "supervised" as const,
    onEvent: (event: HarnessEvent) => events.push(event),
  };
  await registry.sendHarnessTurn({
    ...input,
    text: "[[fake:background secs=200]] remember umbrellas",
  });
  expect(jobs).toHaveLength(1);
  expect(claude.hasClaudeLiveWork("smoke")).toBe(true);
  const changed = {
    ...input,
    model: "claude:opus-5",
    modelSettings: { effort: "low" },
  };
  await expect(registry.applyHarnessSettings(changed)).resolves.toEqual({
    status: "applied",
  });
  expect(
    await registry.applyHarnessSettings({
      ...changed,
      providerAccountId: "other",
    }),
  ).toMatchObject({ status: "deferred" });
  const hang = registry.sendHarnessTurn({ ...changed, text: "[[fake:hang]]" });
  await until(() =>
    events.some(
      (e) =>
        e.type === "message.delta" && e.text.includes("Waiting for interrupt"),
    ),
  );
  await registry.cancelHarnessTurn("claude", "smoke");
  await hang;
  expect(jobs).toHaveLength(1);
  await registry.sendHarnessTurn({ ...changed, text: "[[fake:recall]]" });
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "message.delta",
      text: expect.stringContaining("Previous user: [[fake:"),
    }),
  );
  expect(wire.spawns).toHaveLength(1);
  // The job ends while this turn runs, so its wake has to wait behind a result.
  await registry.sendHarnessTurn({
    ...changed,
    text: "[[fake:long secs=250]]",
  });
  await until(() => ended.mock.calls.length === 1);
  expect(started).toHaveBeenCalledExactlyOnceWith("job");
  expect(jobs).toEqual([]);
  expect(claude.hasClaudeLiveWork("smoke")).toBe(false);
  expect(wakeEvents).toContainEqual({
    type: "message.delta",
    text: "Job finished.",
  });
  const firstLog = (await readFile(join(directory, "wire.jsonl"), "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(new Set(firstLog.map((line) => line.pid))).toEqual(
    new Set([wire.spawns[0].pid]),
  );
  expect(firstLog[0]).toEqual({ pid: wire.spawns[0].pid });
  const switched = { ...changed, providerAccountId: "other" };
  await expect(registry.applyHarnessSettings(switched)).resolves.toEqual({
    status: "applied",
  });
  await registry.sendHarnessTurn({ ...switched, text: "[[fake:recall]]" });
  expect(wire.spawns).toHaveLength(2);
  expect(wire.spawns[1].args).toContain("--resume");
  await registry.stopHarnessSession("claude", "smoke");
  await registry.sendHarnessTurn({ ...switched, text: "[[fake:recall]]" });
  expect(wire.spawns).toHaveLength(3);
  expect(wire.spawns[2].args).toContain("--resume");
  const costs = [...events, ...wakeEvents].flatMap((e) =>
    e.type === "turn.metrics" ? [e.costUsd] : [],
  );
  expect(costs).toHaveLength(7);
  costs.forEach((cost) => expect(cost).toBeCloseTo(0.01, 9));
  unwatch();
});

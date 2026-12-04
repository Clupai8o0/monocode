import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import {
  askUserQuestionAllowInput,
  assistantToolUses,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  buildControlRequest,
  buildControlResponse,
  isUsageLimitResult,
  parseBackgroundTasks,
  parseControlRequest,
  parseControlResponse,
  parseJsonLine,
  parseTaskNotification,
  streamDeltaFromEvent,
  toClaudePermissionResult,
  toolResultsFromUserMessage,
  turnMetricsFromResult,
  turnStatusFromResult,
  usageLimitFromRateLimitEvent,
} from "../../src/integrations/harness/providers/claude/claudeProtocol";
import {
  addCodexTurnUsage,
  buildThreadStartParams,
  buildTurnStartParams,
  buildTurnSteerParams,
  mapApprovalRequest,
  mapCodexNotification,
  toCodexApprovalDecision,
} from "../../src/integrations/harness/providers/codex/codexProtocol";
import {
  codexQuestionResponse,
  codexQuestions,
} from "../../src/integrations/harness/providers/codex/codexQuestions";
import { questionsFromUnknown } from "../../src/features/sessions/model/userQuestion";

type Frame = Record<string, any>;
type Provider = "claude" | "codex";
const children: ChildProcessWithoutNullStreams[] = [];
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    children.splice(0).map(async (child) => {
      if (child.exitCode === null && child.signalCode === null) {
        const closed = once(child, "close");
        child.kill();
        await closed;
      }
    }),
  );
  await Promise.all(
    directories.splice(0).map((p) => rm(p, { recursive: true, force: true })),
  );
});

async function launch(
  provider: Provider,
  options: {
    home?: string;
    resume?: string;
    fullAccess?: boolean;
    args?: string[];
    env?: Record<string, string>;
    initialize?: boolean;
  } = {},
) {
  const cwd = await mkdtemp(join(tmpdir(), "monocode-fake-test-"));
  directories.push(cwd);
  const log = join(cwd, "wire.jsonl");
  const args =
    provider === "claude"
      ? buildClaudeSpawnArgs({
          model: "fake-model",
          effort: "high",
          permissionMode: options.fullAccess ? "bypassPermissions" : "default",
          resume: options.resume,
        })
      : ["app-server"];
  const child = spawn(
    fileURLToPath(new URL(`./fake-${provider}.mjs`, import.meta.url)),
    [...args, ...(options.args ?? [])],
    {
      cwd,
      env: {
        ...process.env,
        FAKE_AGENT_HOME: options.home ?? join(cwd, "home"),
        FAKE_AGENT_LOG: log,
        FAKE_AGENT_SCENARIO: "reply",
        FAKE_AGENT_SPEED: "0.05",
        ...options.env,
      },
      stdio: ["pipe", "pipe", "pipe"],
    },
  );
  children.push(child);
  const frames: Frame[] = [];
  let stderr = "";
  let failure: Error | undefined;
  child.on("error", (error) => {
    failure = error;
  });
  child.stderr.on("data", (chunk) => {
    stderr += chunk;
  });
  createInterface({ input: child.stdout }).on("line", (line) => {
    try {
      frames.push(parseJsonLine(line) ?? { invalid: line });
    } catch (error) {
      failure = error as Error;
    }
  });
  let requestId = 0;
  const send = (frame: Frame) =>
    child.stdin.write(`${JSON.stringify(frame)}\n`);
  async function wait<T>(
    get: () => T | undefined | false,
    timeout = 2000,
  ): Promise<T> {
    const deadline = Date.now() + timeout;
    while (Date.now() < deadline) {
      if (failure) {
        throw failure;
      }
      const found = get();
      if (found !== undefined && found !== false) {
        return found;
      }
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    throw new Error(
      `Timed out (${provider}): ${JSON.stringify(frames)}; stderr=${stderr}`,
    );
  }
  async function rpc(method: string, params: Frame = {}) {
    const id = ++requestId;
    send({ id, method, params });
    return wait(() => frames.find((f) => f.id === id && !f.method));
  }
  let threadId = "";
  const mapped = () =>
    frames.map((f) => mapCodexNotification(f.method, f.params));
  const ends = () =>
    provider === "claude"
      ? frames.filter((f) => f.type === "result").map(turnStatusFromResult)
      : mapped().flatMap((f) => (f.turnCompleted ? [f.turnCompleted] : []));
  const text = () =>
    provider === "claude"
      ? frames.map((f) => streamDeltaFromEvent(f)?.text ?? "").join("")
      : frames
          .filter((f) => f.method === "item/agentMessage/delta")
          .map((f) => mapCodexNotification(f.method, f.params))
          .flatMap((f) => f.events)
          .flatMap((e) => (e.type === "message.delta" ? [e.text] : []))
          .join("");
  const events = () => mapped().flatMap((f) => f.events);
  async function start(prompt: string) {
    if (provider === "claude") {
      send(buildClaudeUserMessage({ text: prompt }));
    } else {
      return rpc("turn/start", {
        ...buildTurnStartParams({
          threadId,
          prompt,
          runtimeMode: options.fullAccess ? "full-access" : "supervised",
          model: "fake-model",
          effort: "high",
        }),
      });
    }
  }
  const ready = async () => {
    if (provider === "claude") {
      send(buildControlRequest("init", { subtype: "initialize" }));
      await wait(() =>
        frames.find((f) => parseControlResponse(f)?.requestId === "init"),
      );
      threadId = (
        await wait(() =>
          frames.find((f) => f.type === "system" && f.subtype === "init"),
        )
      ).session_id;
    } else {
      await rpc("initialize", {
        clientInfo: { name: "monocode", title: "MonoCode", version: "0.1.0" },
        capabilities: { experimentalApi: true },
      });
      send({ method: "initialized" });
      const opened = await rpc(
        options.resume ? "thread/resume" : "thread/start",
        {
          ...buildThreadStartParams({
            cwd,
            runtimeMode: options.fullAccess ? "full-access" : "supervised",
            model: "fake-model",
          }),
          ...(options.resume ? { threadId: options.resume } : {}),
        },
      );
      expect(opened.error).toBeUndefined();
      threadId = opened.result.thread.id;
    }
  };
  if (options.initialize !== false) {
    await ready();
  }
  return {
    child,
    cwd,
    log,
    frames,
    send,
    rpc,
    wait,
    start,
    ends,
    text,
    events,
    ready,
    get threadId() {
      return threadId;
    },
    get stderr() {
      return stderr;
    },
  };
}

describe.each<Provider>(["claude", "codex"])("fake %s", (provider) => {
  it("streams a Markdown reply with model, effort and cached token usage", async () => {
    const a = await launch(provider);
    await a.start("hello");
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toContain("**Fake reply**");
    expect(a.text()).toContain("model=fake-model effort=high");
    if (provider === "codex") {
      const snapshot = a.frames.find(
        (f) =>
          f.method === "item/completed" &&
          f.params.item.type === "agentMessage",
      )!;
      expect(a.text()).toBe(snapshot.params.item.text);
      expect(
        a.frames.filter((f) => f.method === "item/agentMessage/delta").length,
      ).toBeGreaterThan(1);
    }
    expect(a.ends()[0].status).toBe("completed");
    const usage =
      provider === "claude"
        ? turnMetricsFromResult(a.frames.find((f) => f.type === "result")!)
        : addCodexTurnUsage(
            { turn: {} },
            a.frames.find((f) => f.method === "thread/tokenUsage/updated")!
              .params,
          );
    expect(usage).toMatchObject({ outputTokens: 20, cacheReadTokens: 40 });
    expect(a.frames.every((f) => !f.invalid)).toBe(true);
  });

  it("reports shell execution and output through the real parser", async () => {
    const a = await launch(provider);
    await a.start("[[fake:tool secs=1]]");
    await a.wait(() => a.ends().length === 1);
    if (provider === "claude") {
      expect(a.frames.flatMap(assistantToolUses)).toEqual(
        expect.arrayContaining([expect.objectContaining({ name: "Bash" })]),
      );
      expect(
        a.frames
          .flatMap(toolResultsFromUserMessage)
          .some((r) => r.text.includes("fake shell finished")),
      ).toBe(true);
    } else {
      expect(a.events()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "tool.started", kind: "execute" }),
          expect.objectContaining({
            type: "tool.updated",
            detail: expect.stringContaining("fake shell finished"),
          }),
        ]),
      );
    }
  });

  it("writes deterministic content and reports a file edit", async () => {
    const a = await launch(provider);
    await a.start('[[fake:edit path="nested/fake file.txt"]]');
    await a.wait(() => a.ends().length === 1);
    expect(await readFile(join(a.cwd, "nested/fake file.txt"), "utf8")).toBe(
      "Written by fake-agent.\n",
    );
    if (provider === "claude") {
      expect(
        a.frames.flatMap(assistantToolUses).some((t) => t.name === "Write"),
      ).toBe(true);
    } else {
      expect(a.events()).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "tool.started", kind: "edit" }),
        ]),
      );
    }
  });

  it.each(["allow", "deny"] as const)(
    "handles approval %s",
    async (decision) => {
      const a = await launch(provider);
      await a.start("[[fake:approval]]");
      if (provider === "claude") {
        const request = await a.wait(() =>
          a.frames
            .map(parseControlRequest)
            .find((r) => r?.subtype === "can_use_tool"),
        );
        a.send(
          buildControlResponse(
            request!.requestId,
            toClaudePermissionResult(decision, request!.input ?? {}),
          ),
        );
      } else {
        const request = await a.wait(() =>
          a.frames.find(
            (f) => f.method === "item/commandExecution/requestApproval",
          ),
        );
        const approval = mapApprovalRequest(
          request.method,
          request.params,
          request.id,
        )!;
        expect(approval.kind).toBe("command");
        a.send({
          id: request.id,
          result: {
            decision: toCodexApprovalDecision(decision, approval.kind),
          },
        });
      }
      await a.wait(() => a.ends().length === 1);
      if (provider === "claude") {
        expect(
          a.frames
            .flatMap(assistantToolUses)
            .filter((tool) => tool.name === "Bash"),
        ).toHaveLength(1);
      }
      expect(a.text()).toContain(
        decision === "allow" ? "Shell completed" : "Permission denied",
      );
      const output =
        provider === "claude"
          ? a.frames
              .flatMap(toolResultsFromUserMessage)
              .map((r) => r.text)
              .join("")
          : a
              .events()
              .flatMap((event) =>
                event.type === "tool.updated" ? [event.detail ?? ""] : [],
              )
              .join("");
      expect(output.includes("fake shell finished")).toBe(decision === "allow");
    },
  );

  it("quotes the multiple-choice answer using the app's response builder", async () => {
    const a = await launch(provider);
    await a.start("[[fake:question]]");
    if (provider === "claude") {
      const request = await a.wait(() =>
        a.frames
          .map(parseControlRequest)
          .find((r) => r?.toolName === "AskUserQuestion"),
      );
      const [q] = questionsFromUnknown(request!.input);
      a.send(
        buildControlResponse(request!.requestId, {
          behavior: "allow",
          updatedInput: askUserQuestionAllowInput(request!.input ?? {}, {
            kind: "answered",
            answers: { [q.id]: [q.options[1].id] },
          }),
        }),
      );
    } else {
      const request = await a.wait(() =>
        a.frames.find((f) => f.method === "item/tool/requestUserInput"),
      );
      const questions = codexQuestions(request.params);
      const [q] = questions;
      a.send({
        id: request.id,
        result: codexQuestionResponse(questions, {
          kind: "answered",
          answers: { [q.id]: [q.options[1].id] },
        }),
      });
    }
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toContain('You answered: "Blue"');
  });

  it.each(["hang", "long secs=20", "tool secs=240", "approval", "question"])(
    "interrupts %s promptly and never resumes stale output",
    async (scenario) => {
      const a = await launch(provider);
      await a.start(`[[fake:${scenario}]]`);
      await a.wait(() =>
        a.frames.some((f) =>
          provider === "claude"
            ? f.type === "stream_event" || f.type === "control_request"
            : f.method === "turn/started",
        ),
      );
      const started = Date.now();
      if (provider === "claude") {
        a.send(buildControlRequest("stop", { subtype: "interrupt" }));
        await a.wait(() =>
          a.frames.some((f) => parseControlResponse(f)?.requestId === "stop"),
        );
      } else {
        const turnId = a.frames.find((f) => f.method === "turn/started")!.params
          .turn.id;
        expect(
          (await a.rpc("turn/interrupt", { threadId: a.threadId, turnId }))
            .error,
        ).toBeUndefined();
      }
      await a.wait(() => a.ends().length === 1);
      expect(Date.now() - started).toBeLessThan(2000);
      expect(a.ends()[0].status).toBe("interrupted");
      const count = a.frames.length;
      await new Promise((resolve) => setTimeout(resolve, 220));
      expect(a.frames).toHaveLength(count);
      await a.start("after stop");
      await a.wait(() => a.ends().length === 2);
      expect(a.text()).toContain("after stop");
    },
  );

  it("receives a mid-turn message and answers it without dropping text", async () => {
    const a = await launch(provider);
    await a.start("[[fake:long secs=6]] first");
    await a.wait(() => a.text().length > 0);
    if (provider === "claude") {
      await a.start("second message");
    } else {
      const turnId = a.frames.find((f) => f.method === "turn/started")!.params
        .turn.id;
      const overlap = await a.start("overlapping start");
      expect(overlap!.error.code).toBe(-32600);
      expect(overlap!.error.message).toMatch(/active|progress/i);
      const steered = await a.rpc(
        "turn/steer",
        buildTurnSteerParams({
          threadId: a.threadId,
          expectedTurnId: turnId,
          prompt: "second message",
        }),
      );
      expect(steered.error).toBeUndefined();
    }
    await a.wait(() => a.ends().length === (provider === "claude" ? 2 : 1));
    expect(a.text()).toContain("second message");
    const log = (await readFile(a.log, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    const received = log.find(
      (r) => r.dir === "in" && r.line.includes("second message"),
    );
    const terminal = log.find(
      (r) =>
        r.dir === "out" &&
        (provider === "claude"
          ? JSON.parse(r.line).type === "result"
          : JSON.parse(r.line).method === "turn/completed"),
    );
    expect(received.t).toBeLessThanOrEqual(terminal.t);
    expect(
      log.every(
        (r) =>
          typeof r.t === "number" &&
          ["in", "out"].includes(r.dir) &&
          typeof r.line === "string",
      ),
    ).toBe(true);
  });

  it("restores a transcript in a new process and reports earlier turns", async () => {
    const a = await launch(provider);
    await a.start("[[fake:tool secs=0]] earlier turn");
    await a.wait(() => a.ends().length === 1);
    const home = join(a.cwd, "home");
    const b = await launch(provider, { home, resume: a.threadId });
    await b.start("[[fake:tool secs=0]] new turn");
    await b.wait(() => b.ends().length === 1);
    expect(b.threadId).toBe(a.threadId);
    expect(b.text()).toContain("resumed, 1 earlier turns");
    const ids = (frames: Frame[]) =>
      provider === "claude"
        ? frames.flatMap(assistantToolUses).map((tool) => tool.id)
        : frames
            .filter((frame) => frame.method === "item/started")
            .map((frame) => frame.params.item.id);
    expect(ids(b.frames).some((id) => ids(a.frames).includes(id))).toBe(false);
    if (provider === "codex") {
      expect(
        b.frames.find((frame) => frame.method === "turn/started")!.params.turn
          .id,
      ).not.toBe(
        a.frames.find((frame) => frame.method === "turn/started")!.params.turn
          .id,
      );
    }
  });

  it("leaves a hang's text stream open until interrupted", async () => {
    const a = await launch(provider);
    await a.start("[[fake:hang]]");
    await a.wait(() => a.text().length > 0);
    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(
      a.frames.some((frame) =>
        provider === "claude"
          ? frame.type === "assistant"
          : frame.method === "item/completed",
      ),
    ).toBe(false);
  });

  it("crashes with exit 1 and a useful stderr message", async () => {
    const a = await launch(provider);
    const closed = once(a.child, "close");
    await a.start("[[fake:crash]]");
    const [code] = await closed;
    expect(code).toBe(1);
    expect(a.text()).toContain("Before crash");
    expect(a.stderr).toContain("fake-agent: scripted crash");
  });

  it("reports a usage limit through the real parser", async () => {
    const a = await launch(provider);
    await a.start("[[fake:limit]]");
    await a.wait(() => a.ends().length === 1);
    if (provider === "claude") {
      expect(a.frames.some(isUsageLimitResult)).toBe(true);
      expect(
        a.frames.some((f) => usageLimitFromRateLimitEvent(f) !== null),
      ).toBe(true);
    } else {
      expect(
        a.frames.some(
          (f) => mapCodexNotification(f.method, f.params).usageLimited,
        ),
      ).toBe(true);
    }
    expect(a.ends()[0].status).toBe("failed");
  });

  it("skips approval in full-access mode", async () => {
    const a = await launch(provider, { fullAccess: true });
    await a.start("[[fake:approval]]");
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toContain("Shell completed");
    expect(
      a.frames.some((f) =>
        provider === "claude"
          ? parseControlRequest(f) !== null
          : f.method?.endsWith("requestApproval"),
      ),
    ).toBe(false);
  });

  it("asks in full-access mode with ask=always", async () => {
    const a = await launch(provider, { fullAccess: true });
    await a.start("[[fake:approval ask=always]]");
    if (provider === "claude") {
      const request = await a.wait(() =>
        a.frames
          .map(parseControlRequest)
          .find((r) => r?.subtype === "can_use_tool"),
      );
      a.send(
        buildControlResponse(
          request!.requestId,
          toClaudePermissionResult("allow", request!.input ?? {}),
        ),
      );
    } else {
      const request = await a.wait(() =>
        a.frames.find(
          (f) => f.method === "item/commandExecution/requestApproval",
        ),
      );
      a.send({ id: request.id, result: { decision: "accept" } });
    }
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toContain("Shell completed");
  });

  it("delays initialization for an environment-selected slow start", async () => {
    const a = await launch(provider, {
      initialize: false,
      env: { FAKE_AGENT_SCENARIO: "slow-start secs=5" },
    });
    const started = Date.now();
    const ready = a.ready();
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(a.frames).toHaveLength(0);
    await ready;
    expect(Date.now() - started).toBeGreaterThanOrEqual(240);
    await a.start("[[fake:reply]]");
    await a.wait(() => a.ends().length === 1);
  });

  it("supports an environment default overridden by a message token", async () => {
    const a = await launch(provider, { env: { FAKE_AGENT_SCENARIO: "hang" } });
    await a.start("prefix [[fake:reply]] suffix");
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toContain("prefix");
  });

  it("prints a version and exits without initializing", async () => {
    const a = await launch(provider, {
      initialize: false,
      args: ["--version"],
    });
    if (a.child.exitCode === null) {
      await once(a.child, "close");
    }
    // Version output is deliberately plain text, unlike protocol stdout.
    expect(a.frames[0].invalid).toMatch(/\d+\.\d+\.\d+/);
    expect(a.child.exitCode).toBe(0);
    const log = (await readFile(a.log, "utf8"))
      .trim()
      .split("\n")
      .map((s) => JSON.parse(s));
    expect(log[0]).toMatchObject({ dir: "out", line: a.frames[0].invalid });
  });

  it("lets a 240-second tool finish without a three-minute cutoff", async () => {
    const a = await launch(provider, { env: { FAKE_AGENT_SPEED: "0.001" } });
    const started = Date.now();
    await a.start("[[fake:tool secs=240]]");
    await a.wait(() => a.ends().length === 1);
    expect(Date.now() - started).toBeGreaterThanOrEqual(235);
    expect(a.ends()[0].status).toBe("completed");
    expect(a.text()).toContain("Shell completed");
  });

  it("honors a token-selected slow start without blocking interrupt", async () => {
    const a = await launch(provider);
    const first = a.frames.length;
    const response = await a.start("[[fake:slow-start secs=20]]");
    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(a.text()).toBe("");
    if (provider === "claude") {
      a.send(buildControlRequest("slow-stop", { subtype: "interrupt" }));
    } else {
      await a.rpc("turn/interrupt", {
        threadId: a.threadId,
        turnId: response!.result.turn.id,
      });
    }
    await a.wait(() => a.ends().length === 1);
    expect(a.ends()[0].status).toBe("interrupted");
    expect(
      a.frames
        .slice(first)
        .some(
          (f) =>
            streamDeltaFromEvent(f) || f.method === "item/agentMessage/delta",
        ),
    ).toBe(false);
  });
});

it("Claude queues a second message behind a hang and starts it after interrupt", async () => {
  const a = await launch("claude");
  await a.start("[[fake:hang]]");
  await a.wait(() => a.text().length > 0);
  await a.start("queued behind hang");
  a.send(buildControlRequest("stop-queued", { subtype: "interrupt" }));
  await a.wait(() => a.ends().length === 2);
  expect(a.ends().map((end) => end.status)).toEqual([
    "interrupted",
    "completed",
  ]);
  expect(a.text()).toContain("queued behind hang");
});

it("Codex rejects a stale steer explicitly", async () => {
  const a = await launch("codex");
  const response = await a.rpc(
    "turn/steer",
    buildTurnSteerParams({
      threadId: a.threadId,
      expectedTurnId: "stale",
      prompt: "do not lose this",
    }),
  );
  expect(response.error).toMatchObject({
    code: -32600,
    message: expect.stringContaining("active turn"),
  });
});

it("Codex never policy skips approval independently of sandbox mode", async () => {
  const a = await launch("codex");
  await a.rpc("turn/start", {
    ...buildTurnStartParams({
      threadId: a.threadId,
      prompt: "[[fake:approval]]",
      runtimeMode: "supervised",
      model: "policy-model",
      effort: "low",
    }),
    approvalPolicy: "never",
  });
  await a.wait(() => a.ends().length === 1);
  expect(
    a.frames.some((frame) => frame.method?.endsWith("requestApproval")),
  ).toBe(false);
  expect(a.text()).toContain("model=policy-model effort=low");
});

it("Codex rejects a steer received in the same chunk as interrupt", async () => {
  const a = await launch("codex");
  const opened = await a.start("[[fake:hang]]");
  await a.wait(() => a.text().length > 0);
  const turnId = opened!.result.turn.id;
  const frames = [
    {
      id: 9000,
      method: "turn/interrupt",
      params: { threadId: a.threadId, turnId },
    },
    {
      id: 9001,
      method: "turn/steer",
      params: buildTurnSteerParams({
        threadId: a.threadId,
        expectedTurnId: turnId,
        prompt: "must be rejected",
      }),
    },
  ];
  a.child.stdin.write(
    frames.map((frame) => JSON.stringify(frame)).join("\n") + "\n",
  );
  const rejected = await a.wait(() =>
    a.frames.find((frame) => frame.id === 9001),
  );
  expect(rejected.error.code).toBe(-32600);
  await a.wait(() => a.ends().length === 1);
  expect(a.ends()[0].status).toBe("interrupted");
});

it("Codex marks an interrupted tool item failed, not completed", async () => {
  const a = await launch("codex");
  const opened = await a.start("[[fake:tool secs=240]]");
  await a.wait(() =>
    a.frames.find(
      (f) =>
        f.method === "item/started" &&
        f.params.item.type === "commandExecution",
    ),
  );
  await a.rpc("turn/interrupt", {
    threadId: a.threadId,
    turnId: opened!.result.turn.id,
  });
  await a.wait(() => a.ends().length === 1);
  expect(a.ends()[0].status).toBe("interrupted");
  const done = a.frames.find(
    (f) =>
      f.method === "item/completed" &&
      f.params.item.type === "commandExecution",
  );
  expect(done.params.item.status).toBe("failed");
});

it("Codex answers an interrupt even while initialization is delayed", async () => {
  const a = await launch("codex", {
    initialize: false,
    env: { FAKE_AGENT_SCENARIO: "slow-start secs=20" },
  });
  const response = await a.rpc("turn/interrupt", {
    threadId: "not-started",
    turnId: "not-started",
  });
  expect(response.error).toBeDefined();
  const log = (await readFile(a.log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  // Measure agent latency, excluding Node process startup on a busy host.
  const received = log.find((entry) => entry.dir === "in");
  const answered = log.find((entry) => entry.dir === "out");
  expect(answered.t - received.t).toBeLessThan(200);
});

it("Claude interrupts a user buffered behind slow initialization", async () => {
  const a = await launch("claude", {
    initialize: false,
    env: { FAKE_AGENT_SCENARIO: "slow-start secs=20" },
  });
  a.send(buildControlRequest("init", { subtype: "initialize" }));
  await a.start("buffered user");
  a.send(buildControlRequest("stop-init", { subtype: "interrupt" }));
  await a.wait(() => a.ends().length === 1);
  const log = (await readFile(a.log, "utf8"))
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const received = log.find(
    (entry) =>
      entry.dir === "in" && JSON.parse(entry.line).request_id === "stop-init",
  );
  const terminal = log.find(
    (entry) => entry.dir === "out" && JSON.parse(entry.line).type === "result",
  );
  expect(terminal.t - received.t).toBeLessThan(200);
  expect(a.ends()[0].status).toBe("interrupted");
  expect(a.text()).toBe("");
});

it("Claude reports background completion after the foreground result", async () => {
  const a = await launch("claude");
  await a.start("[[fake:background secs=5]]");
  await a.wait(() => a.ends().length === 1);
  const resultIndex = a.frames.findIndex((f) => f.type === "result");
  expect(
    a.frames
      .slice(0, resultIndex)
      .some((f) => (parseBackgroundTasks(f)?.length ?? 0) > 0),
  ).toBe(true);
  const notice = await a.wait(() =>
    a.frames.find((f) => parseTaskNotification(f)?.status === "completed"),
  );
  expect(a.frames.indexOf(notice)).toBeGreaterThan(resultIndex);
  expect(parseTaskNotification(notice)?.summary).toContain(
    "fake shell finished",
  );
  await a.wait(() =>
    a.frames.some(
      (f, i) => i > resultIndex && parseBackgroundTasks(f)?.length === 0,
    ),
  );
});

it("Claude stop_task cancels a background job before acknowledging success", async () => {
  const a = await launch("claude");
  await a.start("[[fake:background secs=5]]");
  await a.wait(() => a.ends().length === 1);
  const task = a.frames.flatMap(
    (frame) => parseBackgroundTasks(frame) ?? [],
  )[0];
  a.send(
    buildControlRequest("stop-job", {
      subtype: "stop_task",
      task_id: task.taskId,
    }),
  );
  await a.wait(() =>
    a.frames.some(
      (frame) => parseControlResponse(frame)?.requestId === "stop-job",
    ),
  );
  await new Promise((resolve) => setTimeout(resolve, 350));
  expect(
    a.frames.some(
      (frame) => parseTaskNotification(frame)?.status === "completed",
    ),
  ).toBe(false);
  expect(
    a.frames.some(
      (frame) => parseTaskNotification(frame)?.status === "stopped",
    ),
  ).toBe(true);
  expect(
    parseBackgroundTasks(
      a.frames.findLast((frame) => parseBackgroundTasks(frame) !== null)!,
    ),
  ).toEqual([]);
});

it("Claude acknowledges set_model and set_permission_mode", async () => {
  const a = await launch("claude");
  a.send(
    buildControlRequest("model", {
      subtype: "set_model",
      model: "changed-model",
    }),
  );
  a.send(
    buildControlRequest("mode", {
      subtype: "set_permission_mode",
      mode: "bypassPermissions",
    }),
  );
  await a.wait(() =>
    a.frames.some((f) => parseControlResponse(f)?.requestId === "mode"),
  );
  await a.start("[[fake:approval]]");
  await a.wait(() => a.ends().length === 1);
  expect(a.text()).toContain("model=changed-model effort=high");
  expect(a.frames.some((f) => parseControlRequest(f))).toBe(false);
});

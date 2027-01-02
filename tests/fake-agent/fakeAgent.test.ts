import { once } from "node:events";
import { chmod, mkdtemp, readdir, readFile, rm, stat, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { launch, residentMb, type Provider } from "./fakeAgent.testkit";

const FAKE_AGENTS = fileURLToPath(new URL("./bin", import.meta.url));

async function ghTrap() {
  const trap = await mkdtemp(join(tmpdir(), "monocode-gh-trap-"));
  const marker = join(trap, "ran");
  await writeFile(
    join(trap, "gh"),
    `#!/bin/sh\necho trapped > '${marker.replace(/'/g, `'\\''`)}'\n`,
  );
  await chmod(join(trap, "gh"), 0o755);
  return {
    marker,
    path: `${trap}${delimiter}${process.env.PATH ?? ""}`,
    remove: () => rm(trap, { recursive: true, force: true }),
  };
}

function shellOf(provider: Provider, frames: Array<Record<string, any>>) {
  if (provider === "claude") {
    const use = frames
      .flatMap(assistantToolUses)
      .find((tool) => tool.name === "Bash");
    const output = frames
      .flatMap(toolResultsFromUserMessage)
      .map((result) => result.text)
      .join("");
    return { command: use?.input.command, output };
  }
  const item = [...frames]
    .reverse()
    .find(
      (frame) =>
        frame.method === "item/completed" &&
        frame.params?.item?.type === "commandExecution",
    )?.params.item;
  return {
    command: item?.command as string | undefined,
    output: String(item?.aggregatedOutput ?? ""),
  };
}
import {
  askUserQuestionAllowInput,
  assistantToolUses,
  buildControlRequest,
  buildControlResponse,
  isUsageLimitResult,
  parseBackgroundTasks,
  parseControlRequest,
  parseControlResponse,
  parseTaskNotification,
  streamDeltaFromEvent,
  toClaudePermissionResult,
  toolResultsFromUserMessage,
  turnMetricsFromResult,
  usageLimitFromRateLimitEvent,
} from "../../src/integrations/harness/providers/claude/claudeProtocol";
import {
  addCodexTurnUsage,
  buildTurnStartParams,
  buildTurnSteerParams,
  mapApprovalRequest,
  mapCodexNotification,
  toCodexApprovalDecision,
} from "../../src/integrations/harness/providers/codex/codexProtocol";
import { parseCodexModelList } from "../../src/integrations/harness/providers/codex/codexCatalog";
import {
  codexQuestionResponse,
  codexQuestions,
} from "../../src/integrations/harness/providers/codex/codexQuestions";
import { questionsFromUnknown } from "../../src/features/sessions/model/userQuestion";
import {
  initializeVerdict,
  remoteControlLink,
} from "../../src/features/remoteControl/model/remoteControl";

it("Codex garbage emits malformed and unknown frames between valid text", async () => {
  const a = await launch("codex");
  await a.start("[[fake:garbage]] intact");
  await a.wait(() => a.ends().length === 1);
  const bad = a.frames.findIndex((f) => f.invalid);
  expect(bad).toBeGreaterThan(0);
  expect(a.frames[bad - 1].method).toBe("item/completed");
  expect(a.frames[bad + 1].method).toBe("unknown/fakeNotification");
  expect(a.text()).toContain("You said: intact");
});

it("Codex double-complete repeats the same terminal turn id", async () => {
  const a = await launch("codex");
  await a.start("[[fake:double-complete]]");
  await a.wait(() => a.ends().length === 2);
  const ends = a.frames.filter((f) => f.method === "turn/completed");
  expect(ends[0].params).toEqual(ends[1].params);
});

it("Codex deaf acknowledges interrupt and keeps hanging", async () => {
  const a = await launch("codex");
  const start = await a.start("[[fake:deaf]]");
  await a.wait(() => a.text().length > 0);
  expect((await a.rpc("turn/interrupt", { threadId: a.threadId, turnId: start!.result.turn.id })).error).toBeUndefined();
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(a.ends()).toEqual([]);
  expect(a.child.exitCode).toBeNull();
});

it("Codex late emits text for the completed turn after its terminal frame", async () => {
  const a = await launch("codex");
  const start = await a.start("[[fake:late]]");
  const late = await a.wait(() => a.frames.find((f) => f.params?.delta === "OLD TURN LATE TEXT"));
  expect(late.params.turnId).toBe(start!.result.turn.id);
  expect(a.frames.indexOf(late)).toBeGreaterThan(a.frames.findIndex((f) => f.method === "turn/completed"));
});

describe("memory scenario", () => {
  it("parses the size, optional growth and default hold time", async () => {
    const { scenarioFor } = await import("./scenarios.mjs");
    expect(scenarioFor("[[fake:memory mb=4096]]")).toMatchObject({
      name: "memory", mb: 4096, secs: 30,
    });
    expect(scenarioFor("[[fake:memory mb=0.5 grow=4096 secs=60]]")).toMatchObject({
      mb: 0.5, grow: 4096, secs: 60,
    });
    expect(scenarioFor("Do not call tools. [[fake:memory mb=64]]").name).toBe("reply");
  });

  it("ignores invalid memory tokens quoted in naming prompts", async () => {
    const { scenarioFor } = await import("./scenarios.mjs");
    expect(scenarioFor("Do not call tools. [[fake:memory mb=0]]").name).toBe("reply");
  });

  it("refuses missing size and invalid size or growth", async () => {
    const { scenarioFor } = await import("./scenarios.mjs");
    expect(() => scenarioFor("[[fake:memory]]")).toThrow(/mb/);
    for (const value of ["", "0", "-1", "NaN", "Infinity", "4096.1"]) {
      expect(() => scenarioFor(`[[fake:memory mb=${value}]]`)).toThrow(/mb/);
      expect(() => scenarioFor(`[[fake:memory mb=1 grow=${value}]]`)).toThrow(/grow/);
    }
  });

  it("finishes even the longest ramp promptly at zero speed", async () => {
    const a = await launch("claude", { env: { FAKE_AGENT_SPEED: "0" } });
    await a.start("[[fake:memory mb=1 grow=4096]]");
    await a.wait(() => a.ends().length === 1);
    expect(a.text().trim()).toBe("Holding 1 MB\nMemory released");
  });

  it("raises Claude's resident memory and releases it before the turn ends", async () => {
    const a = await launch("claude");
    const before = residentMb(a.child);
    await a.start("[[fake:memory mb=64 secs=12]]");
    await a.wait(() => a.text().includes("Holding 64 MB"));
    expect(residentMb(a.child) - before).toBeGreaterThanOrEqual(48);
    expect(a.ends()).toHaveLength(0);
    await a.wait(() => a.ends().length === 1);
    expect(a.text().trim()).toBe("Holding 64 MB\nMemory released");
    expect(a.ends()[0].status).toBe("completed");
    expect(residentMb(a.child) - before).toBeLessThan(16);
  });

  it("releases a partly grown allocation when Codex is interrupted", async () => {
    const a = await launch("codex");
    const before = residentMb(a.child);
    const turn = await a.start("[[fake:memory mb=64 grow=20]]");
    await a.wait(() => a.text().includes("Holding 64 MB"));
    await a.wait(() => residentMb(a.child) - before >= 16);
    expect(residentMb(a.child) - before).toBeLessThan(48);
    await a.rpc("turn/interrupt", { threadId: a.threadId, turnId: turn!.result.turn.id });
    await a.wait(() => a.ends().length === 1);
    expect(a.ends()[0].status).toBe("interrupted");
    expect(residentMb(a.child) - before).toBeLessThan(12);
    expect(a.text()).not.toContain("Memory released");
  });
});

describe.each<Provider>(["claude", "codex"])("fake %s", (provider) => {
  it.each([
    "Effort: low now, high needed (big)",
    "- [ ] Alpha\\n- [ ] Beta with `code`, [link](https://example.com) and ]",
    "line one\nline two",
    "",
  ])("says exactly the requested text: %s", async (text) => {
    const a = await launch(provider);
    await a.start(`[[fake:say text="${text}"]]`);
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toBe(text.replace(/\\n/g, "\n"));
    expect(a.ends()[0].status).toBe("completed");
  });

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

  it("shell-write and shell-rm really change files through a shell tool", async () => {
    const a = await launch(provider);
    await a.start(
      "[[fake:shell-write path=\"d/it's.txt\" text=\"hi 100% \\ ok\" mode=755]]",
    );
    await a.wait(() => a.ends().length === 1);
    const file = join(a.cwd, "d/it's.txt");
    expect(await readFile(file, "utf8")).toBe("hi 100% \\ ok");
    expect((await stat(file)).mode & 0o777).toBe(0o755);
    if (provider === "claude") {
      const uses = a.frames.flatMap(assistantToolUses);
      expect(uses.some((t) => t.name === "Bash")).toBe(true);
      expect(uses.some((t) => t.name === "Write")).toBe(false);
    } else {
      const events = a.events();
      expect(events).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "tool.started", kind: "execute" }),
        ]),
      );
      expect(events).not.toEqual(
        expect.arrayContaining([
          expect.objectContaining({ type: "tool.started", kind: "edit" }),
        ]),
      );
    }
    await a.start("[[fake:shell-rm path=\"d/it's.txt\"]]");
    await a.wait(() => a.ends().length === 2);
    await expect(stat(file)).rejects.toThrow();
  });

  it("shell-write defaults its text", async () => {
    const a = await launch(provider);
    await a.start("[[fake:shell-write path=x.txt]]");
    await a.wait(() => a.ends().length === 1);
    expect(await readFile(join(a.cwd, "x.txt"), "utf8")).toBe(
      "Written by shell.\n",
    );
  });

  it("shell-write lines=N writes N numbered lines", async () => {
    const a = await launch(provider);
    await a.start("[[fake:shell-write path=big.ts lines=160]]");
    await a.wait(() => a.ends().length === 1);
    const text = await readFile(join(a.cwd, "big.ts"), "utf8");
    expect(text.split("\n").filter(Boolean)).toHaveLength(160);
    expect(text.startsWith("export const line1 = 1;\n")).toBe(true);
  });

  it("pr-create runs the fake gh and shows the pull request url", async () => {
    const trap = await ghTrap();
    try {
      const a = await launch(provider, {
        env: {
          FAKE_GH: JSON.stringify({ create: { repo: "acme/widgets", number: 7 } }),
          MONOCODE_FAKE_AGENTS: FAKE_AGENTS,
          PATH: trap.path,
          FAKE_GH_CANARY: "env-should-not-appear",
        },
      });
      await a.start("[[fake:pr-create]]");
      await a.wait(() => a.ends().length === 1);
      const tool = shellOf(provider, a.frames);
      expect(tool.command).toBe("gh pr create --fill");
      expect(tool.output).toContain("https://github.com/acme/widgets/pull/7");
      expect(a.text()).toContain("Opened the pull request.");
      const spoken = `${tool.output}\n${a.text()}\n${await readFile(a.log, "utf8")}`;
      expect(spoken).not.toContain("env-should-not-appear");
      expect(spoken).not.toContain("FAKE_GH");
      expect(spoken).not.toContain(FAKE_AGENTS);
      await expect(stat(trap.marker)).rejects.toThrow();
    } finally {
      await trap.remove();
    }
  });

  it("pr-create runs nothing when the fake gh is missing", async () => {
    const trap = await ghTrap();
    const empty = await mkdtemp(join(tmpdir(), "monocode-gh-empty-"));
    try {
      for (const extra of [
        { unset: ["MONOCODE_FAKE_AGENTS"], env: {} as Record<string, string> },
        { unset: [] as string[], env: { MONOCODE_FAKE_AGENTS: empty } },
      ]) {
        const a = await launch(provider, {
          unset: extra.unset,
          env: {
            FAKE_GH: JSON.stringify({ create: { repo: "acme/widgets", number: 7 } }),
            PATH: trap.path,
            FAKE_GH_CANARY: "env-should-not-appear",
            ...extra.env,
          },
        });
        await a.start("[[fake:pr-create]]");
        await a.wait(() => a.ends().length === 1);
        const tool = shellOf(provider, a.frames);
        expect(tool.command).toBe("gh pr create --fill");
        expect(tool.output).toBe("fake gh not available");
        expect(a.text()).toContain("No pull request opened.");
        expect(a.text()).not.toContain("https://github.com/");
        const spoken = `${tool.output}\n${a.text()}\n${await readFile(a.log, "utf8")}`;
        expect(spoken).not.toContain("env-should-not-appear");
        expect(spoken).not.toContain("FAKE_GH");
        await expect(stat(trap.marker)).rejects.toThrow();
      }
    } finally {
      await trap.remove();
      await rm(empty, { recursive: true, force: true });
    }
  });

  it("answers a lead nudge with a Reason line", async () => {
    const a = await launch(provider);
    await a.start(
      "You wrote 160 lines yourself with no hand-off. Hand pieces out (Settings → Models and roles) or reply with one line starting `Reason:`",
    );
    await a.wait(() => a.ends().length === 1);
    expect(a.text()).toMatch(/^Reason: /m);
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
      log.filter((r) => r.dir).every(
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

  it("puts the limit's reset a few seconds ahead with reset=N", async () => {
    const before = Date.now();
    const a = await launch(provider);
    await a.start("[[fake:limit reset=40]]");
    await a.wait(() => a.ends().length === 1);
    const resets = a.frames
      .map((f) =>
        provider === "claude"
          ? usageLimitFromRateLimitEvent(f)?.resetsAt
          : f.method === "account/rateLimits/updated"
            ? f.params.rateLimits.primary.resetsAt * 1000
            : undefined,
      )
      .find((at) => at != null);
    // Whole seconds on the wire, so allow one either side.
    expect(resets).toBeGreaterThanOrEqual(before + 39_000);
    expect(resets).toBeLessThanOrEqual(Date.now() + 41_000);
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

it("Codex lists its one model for catalog discovery", async () => {
  const a = await launch("codex");
  const account = await a.rpc("account/read", {});
  expect(account.result).toMatchObject({ account: { type: "chatgpt" } });
  const listed = await a.rpc("model/list", {});
  // The effort list gives smokes an effort chip to click (slot 6b).
  expect(parseCodexModelList(listed.result.data)).toMatchObject([
    { id: "codex:fake-codex", harness: "codex", name: "Fake Codex", nativeId: "fake-codex" },
  ]);
  expect(parseCodexModelList(listed.result.data)[0].settings?.[0]).toMatchObject({
    id: "reasoningEffort",
  });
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

it("Claude peer-send emits SendMessage, leaves a packet for another pid and reports success", async () => {
  const sender = await launch("claude");
  const dir = join(sender.cwd, "peers");
  await sender.start('[[fake:peer-send to=East text="Hello world"]]');
  await sender.wait(() => sender.ends().length === 1);
  const tools = sender.frames.flatMap(assistantToolUses);
  expect(tools).toEqual([{
    id: expect.any(String), name: "SendMessage", input: { to: "East", message: "Hello world" },
  }]);
  expect(sender.frames.flatMap(toolResultsFromUserMessage)).toEqual([{
    toolUseId: tools[0].id, isError: false, text: '{"success":true,"message":"Message sent"}',
  }]);
  expect(sender.text()).toBe("Sent to East");
  // Let the sender check its own inbox once.
  await new Promise((resolve) => setTimeout(resolve, 300));
  expect(sender.ends()).toHaveLength(1);
  const files = await readdir(dir);
  expect(files).toHaveLength(1);
  const packet = JSON.parse(await readFile(join(dir, files[0]), "utf8"));
  expect(packet).toEqual({
    id: expect.any(String), fromPid: sender.child.pid, name: `fake-${sender.child.pid}`, body: "Hello world",
  });
  const stale = join(dir, "peer-stale.json");
  await writeFile(stale, JSON.stringify(packet));
  const old = new Date(Date.now() - 11 * 60_000);
  await utimes(stale, old, old);
  await launch("claude", { env: { FAKE_AGENT_PEER_DIR: dir } });
  expect(await readdir(dir)).toEqual(files);
});

it("just one idle Claude peer claims the message, emits a meta user turn and streams a reply", async () => {
  const sender = await launch("claude");
  const env = { FAKE_AGENT_PEER_DIR: join(sender.cwd, "peers") };
  const receivers = await Promise.all([launch("claude", { env }), launch("claude", { env })]);
  await Promise.all(receivers.map(async (receiver) => {
    await receiver.start("[[fake:say text=Ready]]");
    await receiver.wait(() => receiver.ends().length === 1);
  }));
  await sender.start('[[fake:peer-send to=East text="Hello\\nfriend"]]');
  await sender.wait(() => sender.ends().length === 1);
  const receiver = await sender.wait(() => receivers.find((peer) => peer.ends().length === 2));
  const pid = sender.child.pid;
  const from = `uds:/tmp/cc-socks/${pid}.sock`;
  const name = `fake-${pid}`;
  const body = "Hello\nfriend";
  const record = receiver.frames.find((f) => f.type === "user" && f.isMeta);
  expect(record).toMatchObject({
    origin: { kind: "peer", from, verifiedPeerPid: pid, name, body, msg_id: expect.any(String) },
    message: {
      role: "user",
      content: `Another Claude session sent a message:\n<cross-session-message from="${from}" from-name="${name}">\n${body}\n</cross-session-message>`,
    },
  });
  expect(receiver.text()).toBe(`ReadyGot message: ${body}`);
  expect(receiver.ends()[1].status).toBe("completed");
  expect(await readdir(env.FAKE_AGENT_PEER_DIR)).toEqual([]);
  expect(receivers.flatMap((peer) => peer.frames).filter((f) => f.type === "user" && f.isMeta)).toHaveLength(1);
  expect(sender.ends()).toHaveLength(1);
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
  await a.wait(() => a.ends().length === 2);
  expect(a.text()).toContain("Job finished.");
  expect(a.frames.filter((f) => f.type === "result").at(-1)).toMatchObject({
    origin: { kind: "task-notification" }, total_cost_usd: 0.02, queued_turn_count: 0, num_turns: 1,
  });
});

it("Claude idle interrupt leaves a background job alive", async () => {
  const a = await launch("claude");
  await a.start("[[fake:background secs=5]]");
  await a.wait(() => a.ends().length === 1);
  a.send(buildControlRequest("interrupt", { subtype: "interrupt" }));
  await a.wait(() => a.ends().length === 2);
  expect(a.frames.some((f) => parseTaskNotification(f)?.status === "stopped")).toBe(false);
});

it("Claude deaf acknowledges interrupt without ending", async () => {
  const a = await launch("claude");
  await a.start("[[fake:deaf]]");
  await a.wait(() => a.text().length > 0);
  a.send(buildControlRequest("interrupt", { subtype: "interrupt" }));
  await a.wait(() => a.frames.some((f) => parseControlResponse(f)?.requestId === "interrupt"));
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(a.ends()).toEqual([]);
});

it("Claude dropped ends as an API error that claims success, then answers again", async () => {
  const a = await launch("claude");
  const results = () => a.frames.filter((frame) => frame.type === "result");
  await a.start("[[fake:dropped]]");
  await a.wait(() => results().length === 1);
  expect(results()[0]).toMatchObject({ subtype: "success", is_error: true, terminal_reason: "api_error" });
  await a.start("Continue from where you left off.");
  await a.wait(() => results().length === 2);
  expect(results()[1]).toMatchObject({ subtype: "success", is_error: false });
});

it("Claude killed dies from SIGKILL without a result", async () => {
  const a = await launch("claude");
  await a.start("[[fake:killed]]");
  await a.wait(() => a.child.signalCode !== null);
  expect(a.child.signalCode).toBe("SIGKILL");
  expect(a.ends()).toEqual([]);
});

it("Claude recalls transcript context after set_model and resume", async () => {
  const a = await launch("claude");
  await a.start("remember my umbrella"); await a.wait(() => a.ends().length === 1);
  a.send(buildControlRequest("model", { subtype: "set_model", model: "changed-model" }));
  a.send(buildControlRequest("effort", { subtype: "apply_flag_settings", settings: { effortLevel: "low" } }));
  await a.wait(() => a.frames.some((f) => parseControlResponse(f)?.requestId === "effort"));
  await a.start("[[fake:recall]]"); await a.wait(() => a.ends().length === 2);
  expect(a.text()).toContain("Previous user: remember my umbrella; model=changed-model effort=low");
  const b = await launch("claude", { home: join(a.cwd, "home"), resume: a.threadId });
  await b.start("[[fake:recall]]"); await b.wait(() => b.ends().length === 1);
  expect(b.text()).toContain("Previous user: [[fake:recall]]");
  const lines = (await readFile(a.log, "utf8")).trim().split("\n").map((line) => JSON.parse(line));
  expect(lines[0]).toEqual({ pid: a.child.pid });
  expect(new Set(lines.map((line) => line.pid))).toEqual(new Set([a.child.pid]));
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

describe("naming prompts", () => {
  it("never run file-writing scenarios inside a 'Do not call tools.' prompt", async () => {
    const { scenarioFor } = await import("./scenarios.mjs");
    const quoted = "Do not call tools. Reply with JSON only.\nUser message:\n[[fake:edit path=a.txt]]";
    expect(scenarioFor("[[fake:edit path=a.txt]] go").name).toBe("edit");
    expect(scenarioFor(quoted).name).toBe("reply");
    expect(scenarioFor(quoted.replace("edit path=a.txt", "shell-rm path=a.txt")).name).toBe("reply");
    expect(scenarioFor(quoted.replace("edit path=a.txt", "pr-create")).name).toBe("reply");
    expect(scenarioFor("[[fake:pr-create]]").name).toBe("pr-create");
    expect(scenarioFor("Do not call tools. [[fake:hang]]").name).toBe("hang");
  });
});

describe.each<Provider>(["claude", "codex"])(
  "fake %s app scenario",
  (provider) => {
    const TOKEN = "s3cret-token-value";
    async function fakeCli(failAction = "none") {
      const dir = await mkdtemp(join(tmpdir(), "monocode-fake-cli-"));
      const file = join(dir, "mono code");
      await writeFile(
        file,
        `#!/bin/sh
if [ "$1" = app ]; then shift; fi
echo "args:$*" "\${MONOCODE_APP_TOKEN:+token-present}" >&2
if [ "$1" = "${failAction}" ]; then echo oops >&2; exit 3; fi
if [ "$1" = "sessions.list" ]; then echo '{"ok":true,"result":{"sessions":[{"id":"a","busy":true},{"id":"s","self":true},{"id":"b","title":"claude · one"},{"id":"c","title":"claude · peer-two"}]}}'; fi
`,
      );
      await chmod(file, 0o755);
      return `'${file}' app`;
    }
    const note = (cli: string) => `\n\nRun \`${cli} --help\` when you need it.`;
    const env = { MONOCODE_APP_TOKEN: TOKEN, MONOCODE_APP_ENDPOINT: "http://x" };

    it("runs the CLI named in the note and replies with its output", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(
        `[[fake:app action=sessions.list json='{"q":"it"}']]${note(cli)}`,
      );
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("App CLI sessions.list exit 0");
      expect(a.text()).toContain(
        `args:sessions.list --json {"q":"it"} token-present`,
      );
      expect(a.text()).not.toContain(TOKEN);
      expect(await readFile(a.log, "utf8")).not.toContain(TOKEN);
    });

    it("reports a failing exit code with stderr", async () => {
      const cli = await fakeCli("sessions.list");
      const a = await launch(provider, { env });
      await a.start(`[[fake:app action=sessions.list]]${note(cli)}`);
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("App CLI sessions.list exit 3");
      expect(a.text()).toContain("oops");
    });

    it("to=other lists, then sends to the first idle session", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(`[[fake:app to=other prompt="hi there"]]${note(cli)}`);
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("App CLI sessions.send exit 0");
      expect(a.text()).toContain(
        `args:sessions.send --json {"sessionId":"b","prompt":"hi there"}`,
      );
    });

    it("to=<title> sends to the peer whose title matches", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(`[[fake:app to=peer-two prompt=x]]${note(cli)}`);
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain(`"sessionId":"c"`);
    });

    it("never picks the caller's own session", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(`[[fake:app to=claude prompt=x]]${note(cli)}`);
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain(`"sessionId":"b"`);
      expect(a.text()).not.toContain(`"sessionId":"s"`);
    });

    it("keeps the note from an earlier turn that ran another scenario", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(`[[fake:reply]] hello${note(cli)}`);
      await a.wait(() => a.ends().length === 1);
      await a.start("[[fake:app action=sessions.list]]");
      await a.wait(() => a.ends().length === 2);
      expect(a.text()).toContain("App CLI sessions.list exit 0");
      expect(a.text()).not.toContain("App CLI note missing.");
    });

    it("replies when the note is missing", async () => {
      const a = await launch(provider, { env });
      await a.start("[[fake:app action=sessions.list]]");
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("App CLI note missing.");
    });

    it("never runs inside a 'Do not call tools.' prompt", async () => {
      const cli = await fakeCli();
      const a = await launch(provider, { env });
      await a.start(
        `Do not call tools.\n[[fake:app action=sessions.list]]${note(cli)}`,
      );
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).not.toContain("App CLI");
    });

    it("control runs the lead's control CLI from the orchestration note", async () => {
      const app = await fakeCli();
      const control = app.replace(/ app$/, " control");
      const a = await launch(provider, { env });
      // A worker prompt with its own token is written with JSON escapes so the
      // lead's token still ends at the first "]]".
      await a.start(
        `[[fake:control action=delegate json='{"title":"t","prompt":"\\u005b\\u005bfake:long\\u005d\\u005d"}']]\n\n<monocode_orchestration>\nCoordinate using ${control}. Run \`${control} --help\` before your first command.`,
      );
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("Control CLI delegate exit 0");
      expect(a.text()).toContain(
        `args:control delegate --json {"title":"t","prompt":"\\u005b\\u005bfake:long\\u005d\\u005d"}`,
      );
    });

    it("control replies when the orchestration note is missing", async () => {
      const a = await launch(provider, { env });
      await a.start("[[fake:control action=list]]");
      await a.wait(() => a.ends().length === 1);
      expect(a.text()).toContain("Control CLI note missing.");
    });
  },
);

it("Claude fake initialize and remote_control follow FAKE_CLAUDE_REMOTE_CONTROL", async () => {
  const a = await launch("claude", { env: { FAKE_CLAUDE_REMOTE_CONTROL: "auto" } });
  a.send(buildControlRequest("rc-init", { subtype: "initialize" }));
  await a.wait(() =>
    a.frames.some((f) => parseControlResponse(f)?.requestId === "rc-init"),
  );
  const init = parseControlResponse(
    a.frames.find((f) => parseControlResponse(f)?.requestId === "rc-init")!,
  )!;
  expect(initializeVerdict(init.payload ?? {})).toEqual({
    auto: true,
    available: true,
  });

  a.send(
    buildControlRequest("rc-on", { subtype: "remote_control", enabled: true }),
  );
  await a.wait(() =>
    a.frames.some((f) => parseControlResponse(f)?.requestId === "rc-on"),
  );
  const on = parseControlResponse(
    a.frames.find((f) => parseControlResponse(f)?.requestId === "rc-on")!,
  )!;
  expect(remoteControlLink(on.payload ?? {})).toBe(
    "https://claude.ai/code/session_fake1",
  );

  const offAgent = await launch("claude", {
    env: { FAKE_CLAUDE_REMOTE_CONTROL: "unavailable" },
  });
  offAgent.send(buildControlRequest("u-init", { subtype: "initialize" }));
  await offAgent.wait(() =>
    offAgent.frames.some(
      (f) => parseControlResponse(f)?.requestId === "u-init",
    ),
  );
  const unavailable = parseControlResponse(
    offAgent.frames.find(
      (f) => parseControlResponse(f)?.requestId === "u-init",
    )!,
  )!;
  expect(initializeVerdict(unavailable.payload ?? {})).toEqual({
    auto: false,
    available: false,
  });
});

it("Claude fake checklist-tool emits mcp__side-checklist__checklist", async () => {
  const a = await launch("claude");
  await a.start(
    `[[fake:checklist-tool json='{"action":"set","title":"Steps","items":["one"]}']]`,
  );
  await a.wait(() => a.ends().length === 1);
  const message = a.frames.find((f) => f.type === "assistant");
  const tools = assistantToolUses(message!);
  expect(tools[0]?.name).toBe("mcp__side-checklist__checklist");
  expect(tools[0]?.input).toMatchObject({
    action: "set",
    title: "Steps",
    items: ["one"],
  });
  const user = a.frames.find(
    (f) =>
      f.type === "user" && toolResultsFromUserMessage(f).some((r) => !r.isError),
  );
  expect(toolResultsFromUserMessage(user!).some((r) => r.text.includes("ok"))).toBe(
    true,
  );
});

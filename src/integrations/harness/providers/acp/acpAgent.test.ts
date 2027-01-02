import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, mkdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as delay } from "node:timers/promises";
import { afterAll, afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { acquireHarnessBridge, configureChildBackend } from "../../core/child";
import { type HarnessEvent, type SendTurnInput, TurnNotReadyError } from "../../core/types";
import { addedAgents, agentStart, setAddedAgents } from "../../../../features/sessions/model/addedAgents";
import { modelsFor, resetHarnessModelOverlays } from "../../../../features/sessions/model/models";
import { acpAdapter, acpHostProvider } from "./acpAdapter";
import { acpSignInMethods, noteModes, signInAcpAgent } from "./acpAgent";
import { discoverAcpModels } from "./acpCatalog";

// Every test starts real programs, which is slow on a busy computer.
vi.setConfig({ testTimeout: 20_000 });

const id = "acp-test";
const chat = "thread";
const launcher = resolve("tests/fake-agent/bin/fake-any");
let program: string;
const children = new Map<string, ChildProcessWithoutNullStreams>();
const handlers = new Map<string, (event: { payload: unknown }) => void>();
const sent: { method?: string; id?: number | string; params?: Record<string, unknown>; result?: unknown; error?: unknown }[] = [];
const starts: string[] = [];
const events: HarnessEvent[] = [];
let cwd: string;
let flags: string[];
let release: () => void;
let adapter: ReturnType<typeof acpAdapter>;
let holdStart: Promise<void> | undefined;
let holdPromptWrite: Promise<void> | undefined;
let failAnswer = false;
let crashRestoringMode = false;
let omitOptions = false;
let refuseResume = false;
let refusePrompt: string | undefined;
let dieAfterReplyTo: string | undefined;
const resuming = new Map<string, number>();

function emit(name: string, sessionId: string, fields: object) {
  handlers.get("harness-" + name)?.({ payload: { sessionId, ...fields } });
}

async function kill(sessionId: string) {
  const child = children.get(sessionId);
  if (child) {
    const closed = once(child, "close");
    child.kill();
    await closed;
  }
}

beforeAll(async () => {
  setAddedAgents([{ id, name: "Paper", command: "fake-any", args: [], env: [] }]);
  configureChildBackend({
    async listen(name, handler) {
      handlers.set(name, handler as (event: { payload: unknown }) => void);
      return () => { handlers.delete(name); };
    },
    async invoke<T>(command: string, args: Record<string, unknown> = {}): Promise<T> {
      const sessionId = String(args.sessionId);
      if (command === "harness_spawn_agent") {
        expect(Object.keys(args).sort()).toEqual(["agent", "cwd", "sessionId"]);
        expect([id, "acp-second", "acp-third"]).toContain(args.agent);
        if (!addedAgents().length) {
          throw new Error("This agent isn't on this computer's list. Add it in Settings → More agents.");
        }
        starts.push(sessionId);
        await holdStart;
        const child = spawn(program, flags, { cwd: String(args.cwd), env: { PATH: process.env.PATH } });
        children.set(sessionId, child);
        for (const stream of ["stdout", "stderr"] as const) {
          createInterface({ input: child[stream] }).on("line", (line) => {
            if (omitOptions && stream === "stdout") {
              const frame = JSON.parse(line);
              if (frame.result?.sessionId && resuming.get(sessionId) === frame.id) {
                delete frame.result.configOptions;
                line = JSON.stringify(frame);
              }
            }
            emit(stream, sessionId, { line });
          });
        }
        child.on("close", (code) => {
          children.delete(sessionId);
          emit("exit", sessionId, { pid: child.pid, code });
        });
        await once(child, "spawn");
        return child.pid as T;
      }
      if (command === "harness_write") {
        const frame = JSON.parse(String(args.line));
        sent.push(frame);
        if (frame.method === "session/resume") {
          resuming.set(sessionId, frame.id);
          if (refuseResume) {
            const error = { code: -32603, message: "Internal error" };
            emit("stdout", sessionId, { line: JSON.stringify({ jsonrpc: "2.0", id: frame.id, error }) });
            return undefined as T;
          }
        }
        if (refusePrompt && frame.method === "session/prompt") {
          const error = { code: -32603, message: refusePrompt };
          emit("stdout", sessionId, { line: JSON.stringify({ jsonrpc: "2.0", id: frame.id, error }) });
          return undefined as T;
        }
        if (dieAfterReplyTo && dieAfterReplyTo === frame.method) {
          children.get(sessionId)!.stdin.write(args.line + "\n");
          // The agent's reply has arrived; the app's own write has not returned yet.
          await delay(300);
          return await kill(sessionId) as T;
        }
        if (failAnswer && frame.result?.outcome) {
          throw new Error("Pipe closed");
        }
        if (crashRestoringMode && frame.method === "session/set_config_option" && frame.params.value === "chat") {
          return await kill(sessionId) as T;
        }
        children.get(sessionId)!.stdin.write(args.line + "\n");
        if (frame.method === "session/prompt") {
          await holdPromptWrite;
        }
        return undefined as T;
      }
      if (command === "harness_kill") {
        return await kill(sessionId) as T;
      }
      throw new Error("Unexpected command " + command);
    },
  });
  release = await acquireHarnessBridge();
});

beforeEach(async () => {
  cwd = await mkdtemp(join(tmpdir(), "fake-any-"));
  sent.length = starts.length = events.length = 0;
  flags = [];
  program = launcher;
  adapter = acpAdapter(id);
});

afterEach(async () => {
  vi.useRealTimers();
  holdStart = undefined;
  holdPromptWrite = undefined;
  failAnswer = false;
  crashRestoringMode = false;
  omitOptions = false;
  refuseResume = false;
  refusePrompt = undefined;
  dieAfterReplyTo = undefined;
  resuming.clear();
  resetHarnessModelOverlays();
  await adapter.forgetSession(chat);
  await Promise.all([...children.keys()].map(kill));
  await rm(cwd, { recursive: true, force: true });
});
afterAll(() => {
  release();
  setAddedAgents([]);
});

function turn(text: string, overrides: Partial<SendTurnInput> = {}): SendTurnInput {
  return {
    sessionId: chat, cwd, text, model: id + ":default", runtimeMode: "supervised",
    onEvent: (event) => { events.push(event); }, ...overrides,
  };
}

function reply() {
  return events.flatMap((event) => event.type === "message.delta" ? [event.text] : []).join("");
}

async function until(check: () => boolean) {
  for (let i = 0; i < 2000; i++) {
    if (check()) {
      return;
    }
    await delay(5);
  }
  throw new Error("The expected child event did not arrive");
}

const calls = (method: string) => sent.filter((frame) => frame.method === method);
const approval = () => events.find((event) => event.type === "approval.requested");

it("discovers on isolated children, advertises boolean options and closes every probe", async () => {
  const models = await discoverAcpModels(id, cwd);
  expect(models[0]).toMatchObject({ id: id + ":small", can: ["images", "plan"] });
  expect(models[0].settings?.map((s) => s.id)).toEqual(["effort", "fast"]);
  expect(calls("initialize")[0].params).toMatchObject({
    protocolVersion: 1,
    clientCapabilities: { session: { configOptions: { boolean: {} } }, terminal: false, fs: { readTextFile: false, writeTextFile: false } },
  });
  flags = ["--without=models,modes,images"];
  const [model] = await discoverAcpModels(id, cwd);
  expect(model).toMatchObject({ name: "Default", id: id + ":default", can: [] });
  expect(model).not.toHaveProperty("nativeId");
  expect(new Set(starts).size).toBe(2);
  expect(children.size).toBe(0);
});

it("sets the model first, applies newly offered choices only once and streams usage", async () => {
  await adapter.refreshCatalog?.();
  const input = turn("what are you", { model: id + ":large", modelSettings: { effort: "high", fast: "true", unknown: "yes" } });
  await adapter.sendTurn(input);
  await adapter.sendTurn(input);
  expect(reply()).toContain("model=large effort=high mode=chat");
  expect(calls("session/set_config_option").map((f) => f.params)).toMatchObject([
    { configId: "engine", value: "large" }, { configId: "depth", value: "high" },
    { configId: "turbo", type: "boolean", value: true },
  ]);
  expect(starts).toHaveLength(2);
  const large = modelsFor(id).find((model) => model.nativeId === "large");
  expect(large?.settings?.[0].options.map((choice) => choice.value)).toEqual(["low", "high"]);
  expect(events).toContainEqual({ type: "context", used: 100, window: 8000 });
  expect(events).toContainEqual(expect.objectContaining({ type: "turn.metrics" }));
  expect(events.filter((e) => e.type === "message.completed")).toHaveLength(2);
  await expect(adapter.sendTurn(turn("oops", { model: id + ":removed" }))).rejects.toThrow(/Paper.*removed/);
  expect(calls("session/prompt")).toHaveLength(2);
});

it("supports old models without configuration and queues concurrent sends", async () => {
  flags = ["--old-models", "--without=config"];
  const models = await discoverAcpModels(id, cwd);
  expect(models.map((m) => m.nativeId)).toEqual(["small", "large"]);
  const input = turn("what are you", { model: id + ":large", modelSettings: { effort: "high" } });
  await Promise.all([adapter.sendTurn(input), adapter.sendTurn(input)]);
  expect(calls("session/set_model")).toHaveLength(1);
  expect(calls("session/set_config_option")).toHaveLength(0);
  expect(reply()).toContain("model=large");
  expect(calls("session/new")).toHaveLength(2);
  await adapter.stopSession(chat);
  await adapter.sendTurn(input);
  expect(calls("session/resume")).toHaveLength(1);
  expect(calls("session/set_model")).toHaveLength(1);
});

it.each(["--without=load", "--without=resume"])("restores history without replay %s", async (flag) => {
  flags = [flag];
  await adapter.sendTurn(turn("hello"));
  await adapter.stopSession(chat);
  events.length = 0;
  await adapter.sendTurn(turn("recall"));
  expect(reply()).toBe("Earlier: hello");
  expect(calls(flag.endsWith("load") ? "session/resume" : "session/load")).toHaveLength(1);
  expect(events.filter((e) => e.type === "session.providerBound")).toHaveLength(1);
  await adapter.forgetSession(chat);
  await adapter.sendTurn(turn("fresh"));
  expect(calls("session/new")).toHaveLength(2);
});

it.each(["--without=resume,load", "--without=load"])("notices a lost conversation once %s", async (flag) => {
  flags = [flag];
  adapter.bindSession(chat, "gone", cwd);
  await adapter.sendTurn(turn("hello"));
  await adapter.sendTurn(turn("again"));
  expect(events.filter((e) => e.type === "status")).toEqual([
    expect.objectContaining({ text: expect.stringMatching(/earlier messages/) }),
  ]);
  expect(calls("session/new")).toHaveLength(1);
});

it("does not share a process or a binding across agent ids or folders", async () => {
  await adapter.sendTurn(turn("first"));
  const other = acpAdapter("acp-second");
  await other.sendTurn(turn("second", { model: "acp-second:default" }));
  await other.forgetSession(chat);
  await adapter.sendTurn(turn("again"));
  await mkdir(join(cwd, "elsewhere"));
  await adapter.sendTurn(turn("moved", { cwd: join(cwd, "elsewhere") }));
  expect(calls("session/new")).toHaveLength(3);
  expect(calls("session/resume")).toHaveLength(0);
});

it("uses opaque permission options and text request ids even with an immediate supervised answer", async () => {
  flags = ["--text-ids"];
  await adapter.sendTurn(turn("edit example.txt", { onEvent(event) {
    events.push(event);
    if (event.type === "approval.requested") {
      adapter.respondApproval(chat, event.requestId, "allow");
    }
  } }));
  // The phones read it as a 32-bit number.
  expect(approval()?.requestId).toBeGreaterThan(0);
  expect(approval()?.requestId).toBeLessThan(2 ** 31);
  expect(sent).toContainEqual(expect.objectContaining({
    id: "permission-1", result: { outcome: { outcome: "selected", optionId: "once-yes" } },
  }));
  expect(await readFile(join(cwd, "example.txt"), "utf8")).toContain("fake-any");
  await adapter.sendTurn(turn("edit auto.txt", { runtimeMode: "auto-accept-edits" }));
  expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(1);
  expect(await readFile(join(cwd, "auto.txt"), "utf8")).toContain("fake-any");
});

it.each(["--without=config", "--old-models"])("plans without editing and restores the mode %s", async (flag) => {
  flags = [flag];
  await adapter.sendTurn(turn("what are you edit nope.txt", { intent: "plan", runtimeMode: "full-access" }));
  expect(reply()).toContain("mode=plan");
  await expect(readFile(join(cwd, "nope.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  await adapter.stopSession(chat);
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=chat");
  expect(approval()).toBeUndefined();
});

it("declines unsupported plans and inline images but sends file links", async () => {
  flags = ["--without=modes,images"];
  const image = { id: "img", kind: "image" as const, name: "pic", mimeType: "image/png", size: 1, data: "AA==" };
  await expect(adapter.sendTurn(turn("plan", { intent: "plan" }))).rejects.toThrow("Paper has no plan mode.");
  await expect(adapter.sendTurn(turn("see", { attachments: [image] }))).rejects.toThrow("Paper can't read images.");
  await adapter.sendTurn(turn("see", { attachments: [{ ...image, path: "/a b" }] }));
  expect(calls("session/prompt")).toHaveLength(1);
  expect(calls("session/prompt")[0].params?.prompt).toMatchObject([{}, { type: "resource_link", uri: "file:///a%20b" }]);
});

it("recognizes sign-in by code, lists methods and authenticates in a disposable process", async () => {
  flags = ["--signed-out"];
  await expect(discoverAcpModels(id, cwd)).rejects.toThrow(/Paper is signed out/);
  expect(await acpSignInMethods(id)).toContainEqual(expect.objectContaining({ kind: "agent", id: "web" }));
  await expect(signInAcpAgent(id, "cli")).rejects.toThrow(/terminal.*Run login/);
  await signInAcpAgent(id);
  expect(calls("authenticate").map((f) => f.params)).toEqual([{ methodId: "web" }]);
  expect(children.size).toBe(0);
});

it.each([["2", "newer"], ["0", "older"]])("rejects version %s and stops the child", async (version, language) => {
  flags = ["--version=" + version];
  await expect(adapter.sendTurn(turn("hello"))).rejects.toThrow("Paper speaks a" + (version === "0" ? "n " : " ") + language + " language");
  expect(children.size).toBe(0);
});

it("times out an unresponsive hello", async () => {
  flags = ["--silent"];
  vi.useFakeTimers();
  const check = expect(discoverAcpModels(id, cwd)).rejects.toThrow("Paper did not start.");
  await until(() => calls("initialize").length > 0);
  await vi.advanceTimersByTimeAsync(45_001);
  await check;
  expect(children.size).toBe(0);
});

it("cancels open approvals immediately, ignores stale output and resumes after the stop deadline", async () => {
  flags = ["--slow-stop", "--text-ids"];
  vi.useFakeTimers();
  const first = adapter.sendTurn(turn("edit nope.txt"));
  await until(() => !!approval());
  await adapter.cancelTurn(chat);
  await first;
  expect(sent).toContainEqual(expect.objectContaining({
    id: "permission-1", result: { outcome: { outcome: "cancelled" } },
  }));
  expect(calls("session/cancel")).toHaveLength(1);
  expect(events).toContainEqual(expect.objectContaining({ type: "approval.resolved", decision: "cancelled" }));
  events.length = 0;
  const next = adapter.sendTurn(turn("next"));
  await vi.advanceTimersByTimeAsync(4_999);
  expect(starts).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(2);
  await next;
  expect(starts).toHaveLength(2);
  expect(calls("session/resume")).toHaveLength(1);
  expect(reply()).toBe("Echo: next");
});

it("restores plan mode after cancellation without leaking the previous turn", async () => {
  await adapter.sendTurn(turn("waiting", { intent: "plan", onAccepted() { void adapter.cancelTurn(chat); } }));
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=chat");
  expect(reply()).not.toContain("waiting");
  expect(starts).toHaveLength(1);
});

it("drops a cancelled start before it reaches the agent", async () => {
  let start!: () => void;
  holdStart = new Promise<void>((resolve) => { start = resolve; });
  const pending = adapter.sendTurn(turn("cancel me"));
  await until(() => starts.length === 1);
  await adapter.cancelTurn(chat);
  start();
  await pending;
  await adapter.sendTurn(turn("new"));
  expect(calls("session/prompt")).toHaveLength(1);
  expect(reply()).toBe("Echo: new");
});

it("fails on a crash, reports a clean last line, ends the session and resumes", async () => {
  flags = ["--crash-mid-turn"];
  await expect(adapter.sendTurn(turn("crash"))).rejects.toThrow(/Paper.*scripted crash/);
  expect(events.slice(-2)).toMatchObject([{ type: "session.error" }, { type: "session.ended" }]);
  expect(events.filter((event) => event.type === "session.error")).toHaveLength(1);
  flags = [];
  await adapter.sendTurn(turn("next"));
  expect(calls("session/resume")).toHaveLength(1);
});

it("provides the host contract without steering or questions", async () => {
  expect(adapter.canSteer).toBe(false);
  await expect(adapter.steerTurn(turn("text"))).rejects.toBeInstanceOf(TurnNotReadyError);
  const host = acpHostProvider(id);
  expect(host.steer).toBeUndefined();
  expect(() => host.answer(chat, 0, { kind: "skipped" })).toThrow(/questions/);
  await host.send(turn("ping"));
  await host.stop(chat);
  expect(reply()).toBe("Echo: ping");
  expect(children.size).toBe(0);
});

it("keeps a chat without resume when input validation fails before submission", async () => {
  flags = ["--without=resume,load,modes"];
  await adapter.sendTurn(turn("keep this"));
  await expect(adapter.sendTurn(turn("plan", { intent: "plan" }))).rejects.toThrow("Paper has no plan mode.");
  await expect(adapter.sendTurn(turn("removed", { model: id + ":gone" }))).rejects.toThrow("gone");
  events.length = 0;
  await adapter.sendTurn(turn("recall"));
  expect(starts).toHaveLength(1);
  expect(reply()).toBe("Earlier: keep this");
});

it("filters foreign updates, routes subagents and rejects unknown requests", async () => {
  const pending = adapter.sendTurn(turn("edit hold.txt"));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  const inject = (frame: object) => emit("stdout", starts[0], { line: JSON.stringify(frame) });
  const update = (owner: unknown, update: object) => inject({ method: "session/update", params: { sessionId: owner, update } });
  const message = { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "nested" } };
  update("another", message);
  update("another", { sessionUpdate: "usage_update", used: 999, size: 1234 });
  update(sessionId, { sessionUpdate: "tool_call", toolCallId: "parent", kind: "agent", title: "Delegate" });
  update("another", { ...message, _meta: { parentToolCallId: "parent" } });
  inject({ id: "unknown", method: "terminal/create" });
  adapter.respondApproval(chat, approval()!.requestId, "deny");
  await pending;
  expect(sent).toContainEqual(expect.objectContaining({ id: "unknown", error: expect.objectContaining({ code: -32601 }) }));
  expect(events).toContainEqual(expect.objectContaining({ type: "agent.step", callId: "parent", text: "nested" }));
  expect(events).not.toContainEqual(expect.objectContaining({ type: "context", used: 999 }));
  expect(reply()).toBe("Echo: edit hold.txt");
  await expect(readFile(join(cwd, "hold.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("calls something a read only when the agent does", async () => {
  const pending = adapter.sendTurn(turn("edit hold.txt"));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  const inject = (method: string, params: object, id?: string) =>
    emit("stdout", starts[0], { line: JSON.stringify({ id, method, params: { sessionId, ...params } }) });
  const update = (toolCallId: string, fields: object) =>
    inject("session/update", { update: { sessionUpdate: "tool_call_update", toolCallId, ...fields } });
  const shown = (callId: string) => events.flatMap((event) => {
    const { callId: from, title, preview } = event as { callId?: string; title?: string; preview?: { kind: string } };
    return from === callId ? [[event.type, title, preview?.kind]] : [];
  });
  const options = [{ kind: "allow_once", optionId: "yes" }];
  const locations = [{ path: "/work/notes.txt" }];

  // Goose names the tool once, then only sends where it wrote.
  update("goose", { title: "write · /work/notes.txt", rawInput: { path: "/work/notes.txt" } });
  inject("session/request_permission", { toolCall: { toolCallId: "goose", kind: "other" }, options }, "goose");
  update("goose", { status: "completed", locations });
  expect(shown("goose").map(([, , kind]) => kind)).toEqual(["write", "write", "write", "write"]);
  expect(shown("goose").map(([type]) => type)).toContain("approval.requested");
  expect(JSON.stringify(shown("goose"))).not.toMatch(/"read/i);

  // A tool with any other name keeps it.
  update("other", { title: "store/overwrite_note", kind: "other", locations });
  update("query", { title: "run_sql", rawInput: { query: "DROP TABLE notes" } });
  inject("session/request_permission", { toolCall: { rawInput: { path: "/work/notes.txt" } }, options }, "nameless");
  expect(shown("other")).toEqual([["tool.updated", "store/overwrite_note: /work/notes.txt", undefined]]);
  expect(shown("query")).toEqual([["tool.updated", "run_sql: DROP TABLE notes", undefined]]);
  expect(events[events.length - 1]).toMatchObject({ type: "approval.requested", title: "Tool call: /work/notes.txt" });

  update("read", { title: "read_file", kind: "read", locations });
  expect(shown("read")).toEqual([["tool.updated", "Read /work/notes.txt", "read"]]);
  await adapter.cancelTurn(chat);
  await pending;
});

it("puts the whole shell script on the call, and remembers nothing for its completion", async () => {
  // Its own chat, so a finished shell call does not use up the shared chat's one warning.
  const thread = "shell-script-thread";
  const pending = adapter.sendTurn(turn("edit hold.txt", { sessionId: thread }));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  const script = "git push\ngh pr view 5";
  const inject = (update: object) => emit("stdout", starts[0], {
    line: JSON.stringify({ method: "session/update", params: { sessionId, update } }),
  });
  inject({
    sessionUpdate: "tool_call",
    toolCallId: "shell-script-acp",
    kind: "execute",
    title: "Bash",
    status: "in_progress",
    rawInput: { command: script },
  });
  inject({
    sessionUpdate: "tool_call_update",
    toolCallId: "shell-script-acp",
    kind: "execute",
    status: "completed",
  });
  const shell = events.filter((event) =>
    (event.type === "tool.started" || event.type === "tool.updated") &&
    event.callId === "shell-script-acp");
  expect(shell.map((event) => event.command)).toEqual([script, undefined]);
  expect(shell[0]).toMatchObject({ type: "tool.updated", title: "git push" });
  expect(shell[1]).toMatchObject({ type: "tool.updated", status: "completed" });
  await adapter.cancelTurn(thread);
  await pending;
  await adapter.forgetSession(thread);
});

it("never grants a request on what was said before it", async () => {
  await adapter.sendTurn(turn("plan", { intent: "plan", onAccepted() {
    const sessionId = calls("session/prompt")[0].params?.sessionId;
    emit("stdout", starts[0], { line: JSON.stringify({ method: "session/update", params: {
      sessionId, update: { sessionUpdate: "tool_call", toolCallId: "early", kind: "read", title: "Read notes" } } }) });
    emit("stdout", starts[0], { line: JSON.stringify({ id: "early", method: "session/request_permission", params: {
      sessionId, toolCall: { toolCallId: "early" },
      options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }] } }) });
  } }));
  expect(sent.find((call) => call.id === "early")?.result).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
});

it("restores the mode when a prompt fails and handles a signed-out response", async () => {
  await expect(adapter.sendTurn(turn("plan", { intent: "plan", onAccepted() {
    emit("stdout", starts[0], { line: JSON.stringify({
      id: calls("session/prompt")[0].id, error: { code: -32000, message: "Unavailable" },
    }) });
  } }))).rejects.toThrow(/Paper is signed out/);
  expect(calls("session/set_config_option").map((call) => call.params?.value)).toEqual(["plan", "chat"]);
});

it("cancels every outstanding approval and drops queued prompts on stop", async () => {
  const first = adapter.sendTurn(turn("edit hold.txt"));
  const queued = adapter.sendTurn(turn("must not run"));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  emit("stdout", starts[0], { line: JSON.stringify({
    id: "second", method: "session/request_permission", params: {
      sessionId, toolCall: { kind: "execute", title: "Run" },
      options: [{ kind: "allow_once", optionId: "ok" }],
    },
  }) });
  await adapter.cancelTurn(chat);
  await Promise.all([first, queued]);
  expect(sent.filter((f) => f.result)).toMatchObject([
    { id: 1, result: { outcome: { outcome: "cancelled" } } },
    { id: "second", result: { outcome: { outcome: "cancelled" } } },
  ]);
  await adapter.sendTurn(turn("next"));
  expect(calls("session/prompt")).toHaveLength(2);
  expect(reply()).toBe("Echo: next");
});

it("never applies an old approval to a different child that reused its wire id", async () => {
  flags = ["--text-ids"];
  const first = adapter.sendTurn(turn("edit first.txt"));
  await until(() => !!approval());
  const old = approval()!.requestId;
  await adapter.stopSession(chat);
  await first;
  events.length = 0;
  const second = adapter.sendTurn(turn("edit second.txt"));
  await until(() => !!approval());
  adapter.respondApproval(chat, old, "allow");
  expect(approval()!.requestId).not.toBe(old);
  adapter.respondApproval(chat, approval()!.requestId, "deny");
  await second;
  await expect(readFile(join(cwd, "second.txt"))).rejects.toMatchObject({ code: "ENOENT" });
});

it("does not treat an edit as a read based on an agent-specific field", async () => {
  await adapter.sendTurn(turn("plan", { intent: "plan", runtimeMode: "full-access", onAccepted() {
    emit("stdout", starts[0], { line: JSON.stringify({
      id: "conflicting", method: "session/request_permission", params: {
        sessionId: calls("session/prompt")[0].params?.sessionId,
        toolCall: { kind: "edit", rawInput: { variant: "read" } },
        options: [{ kind: "allow_once", optionId: "yes" }, { kind: "reject_once", optionId: "no" }],
      },
    }) });
  } }));
  expect(sent.find((call) => call.id === "conflicting")?.result).toEqual({
    outcome: { outcome: "selected", optionId: "no" },
  });
});

it("recovers the earlier mode when a forced restart resumes a plan", async () => {
  flags = ["--crash-mid-turn"];
  await expect(adapter.sendTurn(turn("crash", { intent: "plan" }))).rejects.toThrow(/scripted crash/);
  flags = [];
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=chat");
  expect(calls("session/set_config_option").map((f) => f.params?.value)).toEqual(["plan", "chat"]);
});

it("retries a mode reset interrupted by a crash", async () => {
  crashRestoringMode = true;
  await expect(adapter.sendTurn(turn("plan", { intent: "plan" }))).rejects.toThrow(/stopped unexpectedly/);
  crashRestoringMode = false;
  events.length = 0;
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=chat");
});

it("does not hang the next send when a cancelled child is still starting", async () => {
  let finish!: () => void;
  holdStart = new Promise<void>((resolve) => { finish = resolve; });
  const first = adapter.sendTurn(turn("never"));
  await until(() => starts.length === 1);
  holdStart = undefined;
  await adapter.cancelTurn(chat);
  await first;
  const second = adapter.sendTurn(turn("new"));
  try {
    await until(() => starts.length === 2);
  } finally {
    finish();
  }
  await second;
  await until(() => children.size === 1);
  expect(reply()).toBe("Echo: new");
});

it("does not wait for a blocked write beyond the stop deadline", async () => {
  vi.useFakeTimers();
  let release!: () => void;
  holdPromptWrite = new Promise<void>((resolve) => { release = resolve; });
  const first = adapter.sendTurn(turn("edit hold.txt"));
  await until(() => !!approval());
  await adapter.cancelTurn(chat);
  await first;
  holdPromptWrite = undefined;
  const second = adapter.sendTurn(turn("next"));
  await vi.advanceTimersByTimeAsync(5_001);
  try {
    await until(() => starts.length === 2);
  } finally {
    release();
  }
  await second;
  expect(reply()).toContain("Echo: next");
});

it("lets a task run for hours", async () => {
  vi.useFakeTimers();
  let settled = false;
  const long = adapter.sendTurn(turn("edit hold.txt")).finally(() => { settled = true; });
  await until(() => !!approval());
  await vi.advanceTimersByTimeAsync(3 * 60 * 60_000);
  expect(settled).toBe(false);
  adapter.respondApproval(chat, approval()!.requestId, "allow");
  await long;
  expect(reply()).toContain("Echo: edit hold.txt");
});

it("ends the turn if writing the permission reply fails", async () => {
  vi.useFakeTimers();
  failAnswer = true;
  const check = expect(adapter.sendTurn(turn("edit hold.txt"))).rejects.toThrow(/decision/);
  await until(() => !!approval());
  adapter.respondApproval(chat, approval()!.requestId, "allow");
  await vi.advanceTimersByTimeAsync(5_001);
  await check;
  expect(children.size).toBe(0);
});

it("rejects a foreign permission request with an invented parent", async () => {
  await adapter.sendTurn(turn("hello", { runtimeMode: "full-access", onAccepted() {
    emit("stdout", starts[0], { line: JSON.stringify({
      id: "foreign", method: "session/request_permission", params: {
        sessionId: "unrelated", parentToolCallId: "invented", toolCall: { kind: "edit" },
        options: [{ kind: "allow_once", optionId: "yes" }],
      },
    }) });
  } }));
  expect(sent.find((f) => f.id === "foreign")?.result).toEqual({ outcome: { outcome: "cancelled" } });
});

it("bounds the start even before the backend replies", async () => {
  vi.useFakeTimers();
  holdStart = new Promise<void>(() => {});
  const check = expect(adapter.sendTurn(turn("never"))).rejects.toThrow("Paper did not start.");
  await vi.advanceTimersByTimeAsync(45_001);
  await check;
  expect(calls("initialize")).toEqual([]);
});

it("gives an agent that downloads itself longer to start, and says so", async () => {
  const [paper] = addedAgents();
  setAddedAgents([{ ...paper, command: "npx" }]);
  try {
    vi.useFakeTimers();
    let start!: () => void;
    holdStart = new Promise<void>((resolve) => { start = resolve; });
    const pending = adapter.sendTurn(turn("hello"));
    await vi.advanceTimersByTimeAsync(120_000);
    expect(events).toEqual([{ type: "status", text: expect.stringMatching(/Paper is still starting\..*downloads/) }]);
    start();
    await pending;
    expect(reply()).toBe("Echo: hello");
  } finally {
    setAddedAgents([paper]);
  }
});

it.each(["--free", "--free --without=config"])("switches an agent that edits freely to its asking mode %s", async (flag) => {
  flags = flag.split(" ");
  const first = adapter.sendTurn(turn("edit asked.txt"));
  await until(() => !!approval());
  await expect(readFile(join(cwd, "asked.txt"))).rejects.toMatchObject({ code: "ENOENT" });
  adapter.respondApproval(chat, approval()!.requestId, "allow");
  await first;
  await adapter.sendTurn(turn("plan", { intent: "plan" }));
  events.length = 0;
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=careful");
  expect(events.filter((event) => event.type === "status")).toEqual([]);
});

it("asks again after a restart, even when the resumed chat leaves out its modes", async () => {
  flags = ["--free"];
  await adapter.sendTurn(turn("hello"));
  const session = events.find((event) => event.type === "session.providerBound")!;
  await adapter.forgetSession(chat);
  adapter.bindSession(chat, session.providerSessionId, cwd);
  omitOptions = true;
  await adapter.sendTurn(turn("recall"));
  expect(starts).toHaveLength(2);
  expect(calls("session/set_config_option").map((call) => call.params?.value)).toEqual(["careful", "careful"]);
});

it("sets the asking mode after a restart, even when new chats start out in it", async () => {
  flags = ["--free"];
  await adapter.sendTurn(turn("hello", { runtimeMode: "full-access" }));
  const session = events.find((event) => event.type === "session.providerBound")!;
  await adapter.forgetSession(chat);
  adapter.bindSession(chat, session.providerSessionId, cwd);
  // What a new chat starts in says nothing about this one, which was left editing freely.
  const choices = ["free", "careful", "plan"].map((value) => ({
    value, label: value, ...(value === "careful" && { description: "Ask before every tool call" }),
  }));
  noteModes(agentStart(id), { mode: { configId: "operation", current: "careful", choices }, plan: "plan", settings: new Map() });
  omitOptions = true;
  await adapter.sendTurn(turn("what are you"));
  expect(reply()).toContain("mode=careful");
});

it("starts again when the person approved another command, but not for a new name", async () => {
  const paper = { id, name: "Paper", command: "fake-any", args: [], env: [] } as const;
  await adapter.sendTurn(turn("remember this"));
  try {
    setAddedAgents([{ ...paper, args: [], env: [], name: "Sheet" }]);
    await adapter.sendTurn(turn("hello"));
    expect(starts).toHaveLength(1);
    setAddedAgents([{ ...paper, args: ["--other"], env: [] }]);
    // An idle chat doesn't keep the old command running until its next message.
    await until(() => children.size === 0);
    await adapter.sendTurn(turn("hello"));
    expect(starts).toHaveLength(2);
    expect(calls("session/resume")).toHaveLength(1);
  } finally {
    setAddedAgents([{ ...paper, args: [], env: [] }]);
  }
});

it("goes on without the earlier messages when another command doesn't know the chat", async () => {
  const [paper] = addedAgents();
  await adapter.sendTurn(turn("remember this"));
  refuseResume = true;
  await kill(starts[0]);
  // The same command may just be having a bad moment, so its chat is not given up.
  await expect(adapter.sendTurn(turn("hello"))).rejects.toThrow("could not finish the request");
  expect(calls("session/new")).toHaveLength(1);
  try {
    setAddedAgents([{ ...paper, args: ["--other"] }]);
    await adapter.sendTurn(turn("hello"));
    await adapter.sendTurn(turn("again"));
    expect(calls("session/new")).toHaveLength(2);
    expect(events.filter((event) => event.type === "status")).toEqual([
      expect.objectContaining({ text: expect.stringMatching(/without the earlier messages/) }),
    ]);
  } finally {
    setAddedAgents([paper]);
  }
});

it("asks another command how it asks, instead of trusting what the old one offered", async () => {
  const [paper] = addedAgents();
  flags = ["--without=modes"];
  await adapter.sendTurn(turn("hello"));
  try {
    flags = ["--free"];
    setAddedAgents([{ ...paper, args: ["--free"] }]);
    omitOptions = true;
    await adapter.sendTurn(turn("what are you"));
    expect(calls("session/resume")).toHaveLength(1);
    expect(calls("session/set_config_option").map((call) => call.params?.value)).toEqual(["careful"]);
  } finally {
    setAddedAgents([paper]);
  }
});

it("starts again when the agent was removed and put back during a turn", async () => {
  const [paper] = addedAgents();
  const running = adapter.sendTurn(turn("edit done.txt"));
  await until(() => !!approval());
  setAddedAgents([]);
  setAddedAgents([paper]);
  adapter.respondApproval(chat, approval()!.requestId, "allow");
  await running;
  await adapter.sendTurn(turn("hello"));
  expect(starts).toHaveLength(2);
});

it("lets a turn finish when its agent is removed, and gives a waiting message to no old process", async () => {
  const [paper] = addedAgents();
  const running = adapter.sendTurn(turn("edit done.txt"));
  await until(() => !!approval());
  const waiting = adapter.sendTurn(turn("hello"));
  // It can be refused before the lines below get to look.
  void waiting.catch(() => undefined);
  try {
    setAddedAgents([]);
    adapter.respondApproval(chat, approval()!.requestId, "allow");
    await running;
    await expect(readFile(join(cwd, "done.txt"), "utf8")).resolves.toBeTruthy();
    await expect(waiting).rejects.toThrow("isn't on this computer's list");
    expect(calls("session/prompt")).toHaveLength(1);
    expect(children.size).toBe(0);
  } finally {
    setAddedAgents([paper]);
  }
});

it("finds out how an agent asks when nothing here has seen its modes", async () => {
  flags = ["--free"];
  await adapter.sendTurn(turn("hello"));
  const session = events.find((event) => event.type === "session.providerBound")!;
  const cold = acpAdapter("acp-third");
  cold.bindSession(chat, session.providerSessionId, cwd);
  omitOptions = true;
  sent.length = starts.length = 0;
  await cold.sendTurn(turn("recall", { model: "acp-third:default" }));
  expect(calls("session/set_config_option").map((call) => call.params?.value)).toEqual(["careful"]);
  expect(starts).toHaveLength(2);
  // It looks once, not before every message.
  await cold.sendTurn(turn("recall", { model: "acp-third:default" }));
  expect(starts).toHaveLength(2);
  await cold.forgetSession(chat);
});

it("passes on why an agent gave up while starting", async () => {
  program = "/bin/sh";
  flags = ["-c", "echo 'Unsupported version of glibc' >&2; exit 3"];
  await expect(adapter.sendTurn(turn("hello"))).rejects.toThrow(
    "Paper stopped unexpectedly. Unsupported version of glibc");
  flags = ["-c", "echo 'Error: please log in' >&2; exit 1"];
  await expect(adapter.sendTurn(turn("hello"))).rejects.toThrow("Paper is signed out.");
  flags = ["-c", "exit 1"];
  await expect(adapter.sendTurn(turn("hello"))).rejects.toThrow("Paper did not start. Check the command");
});

it("agrees to later requests only when the person is told so", async () => {
  const pending = adapter.sendTurn(turn("edit hold.txt", { runtimeMode: "supervised" }));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  const ask = (id: string, runtime: string) => emit("stdout", starts[0], { line: JSON.stringify({
    id, method: "session/request_permission", params: {
      sessionId, toolCall: { toolCallId: runtime, kind: "edit", title: "Write notes.txt" }, options: [
        { kind: "allow_always", optionId: "always" }, { kind: "reject_once", optionId: "no" },
      ],
    },
  }) });
  ask("standing", "one");
  await until(() => events.filter((event) => event.type === "approval.requested").length === 2);
  const standing = events.filter((event) => event.type === "approval.requested")[1];
  expect(standing.title).toBe("Write notes.txt (and later ones like it)");
  adapter.respondApproval(chat, standing.requestId, "allow");
  adapter.respondApproval(chat, approval()!.requestId, "deny");
  await pending;
  expect(sent).toContainEqual(expect.objectContaining({
    id: "standing", result: { outcome: { outcome: "selected", optionId: "always" } },
  }));
});

it("never picks a lasting yes by itself outside full access", async () => {
  const pending = adapter.sendTurn(turn("edit held.txt run held", { runtimeMode: "auto-accept-edits" }));
  await until(() => calls("session/prompt").length === 1);
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  emit("stdout", starts[0], { line: JSON.stringify({ id: "lasting", method: "session/request_permission", params: {
    sessionId, toolCall: { toolCallId: "lasting", kind: "edit", title: "Write notes.txt" }, options: [
      { kind: "allow_always", optionId: "always" }, { kind: "reject_once", optionId: "no" },
    ],
  } }) });
  const asked = () => events.filter((event) => event.type === "approval.requested");
  expect(asked().map((event) => event.title)).toContain("Write notes.txt (and later ones like it)");
  for (let i = 0; i < 100 && asked().length; i++) {
    for (const event of asked()) {
      adapter.respondApproval(chat, event.requestId, "deny");
    }
    await delay(5);
  }
  await pending;
  expect(sent.find((frame) => frame.id === "lasting")?.result).toEqual({ outcome: { outcome: "selected", optionId: "no" } });
});

it("does not keep the models of a command that changed meanwhile", async () => {
  let go!: () => void;
  holdStart = new Promise((resolve) => { go = resolve; });
  const pending = discoverAcpModels(id, cwd);
  await until(() => starts.length === 1);
  const now = addedAgents();
  setAddedAgents([{ ...now[0], args: ["--other"] }]);
  go();
  await expect(pending).rejects.toThrow("This agent changed. Try again.");
  setAddedAgents(now);
});

it("leaves an agent's own mode alone in a full access chat", async () => {
  flags = ["--free"];
  await adapter.sendTurn(turn("what are you edit free.txt", { runtimeMode: "full-access" }));
  expect(reply()).toContain("mode=free");
  expect(events.filter((event) => event.type === "status")).toEqual([]);
});

it("says once that an agent acted without asking", async () => {
  flags = ["--never-asks"];
  await adapter.sendTurn(turn("edit allowed.txt", { runtimeMode: "auto-accept-edits" }));
  expect(events.filter((event) => event.type === "status")).toEqual([]);
  await adapter.sendTurn(turn("edit one.txt"));
  await adapter.stopSession(chat);
  await adapter.sendTurn(turn("edit two.txt"));
  expect(events.filter((event) => event.type === "status")).toEqual([
    { type: "status", text: "Paper did this without asking. It decides for itself when to ask." },
  ]);
  // The agent's last update on an edit leaves out what kind of call it was.
  expect(events.filter((event) => event.type === "tool.updated").map((event) => event.kind)).not.toContain(undefined);
});

it("passes on what the agent says went wrong, without the secret in it", async () => {
  await expect(adapter.sendTurn(turn("out of credit"))).rejects.toThrow(
    "Paper could not finish the request. It said: Insufficient balance. [hidden]");
});

it("recovers an omitted legacy selector on a cold bind and retains subsequent switches", async () => {
  flags = ["--old-models"];
  const large = turn("what are you", { model: id + ":large" });
  await adapter.sendTurn(large);
  const bound = events.find((event) => event.type === "session.providerBound")!;
  await adapter.forgetSession(chat);
  adapter = acpAdapter(id);
  adapter.bindSession(chat, bound.providerSessionId, cwd);
  await adapter.sendTurn(large);
  await adapter.sendTurn(turn("what are you", { model: id + ":small" }));
  await adapter.stopSession(chat);
  events.length = 0;
  await adapter.sendTurn(large);
  expect(reply()).toContain("model=large");
});

it("publishes new reasoning choices from a live configuration update", async () => {
  await adapter.refreshCatalog?.();
  const pending = adapter.sendTurn(turn("edit hold.txt"));
  await until(() => !!approval());
  const sessionId = calls("session/prompt")[0].params?.sessionId;
  emit("stdout", starts[1], { line: JSON.stringify({ method: "session/update", params: { sessionId, update: {
    sessionUpdate: "config_option_update", configOptions: [
      { id: "engine", type: "select", category: "model", currentValue: "small", options: [{ value: "small" }] },
      { id: "depth", type: "select", category: "thought_level", currentValue: "deep", options: [{ value: "deep" }] },
    ],
  } } }) });
  adapter.respondApproval(chat, approval()!.requestId, "deny");
  await pending;
  expect(modelsFor(id)[0].settings?.[0].options).toEqual([{ value: "deep", label: "deep" }]);
});

it("retains configuration selectors when a resume returns only the session id", async () => {
  await adapter.sendTurn(turn("first"));
  await adapter.stopSession(chat);
  omitOptions = true;
  const input = turn("what are you", { model: id + ":large", modelSettings: { effort: "high" } });
  await adapter.sendTurn(input);
  expect(starts).toHaveLength(2);
  expect(reply()).toContain("model=large effort=high");
  const session = events.find((e) => e.type === "session.providerBound")!;
  await adapter.forgetSession(chat);
  adapter.bindSession(chat, session.providerSessionId, cwd);
  events.length = 0;
  await adapter.sendTurn(input);
  expect(reply()).toContain("model=large effort=high");
});

it("recovers plan and reasoning without a model selector after a cold resume", async () => {
  flags = ["--without=models"];
  await adapter.sendTurn(turn("first", { modelSettings: { effort: "medium" } }));
  const session = events.find((e) => e.type === "session.providerBound")!;
  await adapter.forgetSession(chat);
  adapter.bindSession(chat, session.providerSessionId, cwd);
  omitOptions = true;
  await adapter.sendTurn(turn("recall"));
  expect(starts).toHaveLength(2);
  await adapter.sendTurn(turn("what are you", { intent: "plan", modelSettings: { effort: "low" } }));
  expect(reply()).toContain("effort=low mode=plan");
  expect(calls("session/set_config_option").map((f) => f.params?.value)).toEqual(["medium", "low", "plan", "chat"]);
});

it("reports a refused message as an error event too, so a limit is seen as a limit", async () => {
  refusePrompt = "Individual quota reached. Resets in 2h";
  const failed = await adapter.sendTurn(turn("one")).then(() => undefined, (error: Error) => error);
  expect(failed?.message).toMatch(/Individual quota reached\. Resets in 2h/);
  const errors = events.filter((event) => event.type === "session.error");
  expect(errors).toEqual([{ type: "session.error", message: failed?.message }]);
});

it("fails the message when the agent dies right after it opened the chat", async () => {
  dieAfterReplyTo = "session/new";
  await expect(adapter.sendTurn(turn("lost"))).rejects.toThrow(/Paper/);
  expect(calls("session/prompt")).toHaveLength(0);
});

it("does not call a message accepted when the agent died while it was being set up", async () => {
  dieAfterReplyTo = "session/set_config_option";
  const onAccepted = vi.fn();
  await expect(adapter.sendTurn(turn("lost", { intent: "plan", onAccepted }))).rejects.toThrow(/Paper/);
  expect(onAccepted).not.toHaveBeenCalled();
});

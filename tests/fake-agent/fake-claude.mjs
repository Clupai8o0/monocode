#!/usr/bin/env node
import {
  appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, renameSync,
  rmSync, statSync, unlinkSync, writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  abortable,
  argValue,
  CLAUDE_USAGE,
  createWire,
  delay,
  editFile,
  runShell,
  runShellCapture,
  fatal,
  FILE_CONTENT,
  limitResetAt,
  longStream,
  OPTIONS,
  pendingReply,
  play,
  printVersion,
  QUESTION,
  scenarioFor,
  SHELL_COMMAND,
  SHELL_OUTPUT,
  stream,
  Transcript,
  uniqueId,
  userText,
  waitForAbort,
  waitForCompaction,
} from "./scenarios.mjs";

const args = process.argv.slice(2);
if (args.includes("--version") || args.includes("-v")) {
  printVersion("2.1.999 (Claude Code fake-agent)");
  process.exit(0);
}
if (args[0] === "auth" && args[1] === "login") {
  // The first browser page never shows, so that login waits until it is
  // stopped. The next one succeeds.
  const tried = join(process.env.CLAUDE_CONFIG_DIR ?? tmpdir(), "fake-login-tried");
  if (!existsSync(tried)) {
    writeFileSync(tried, "");
    await new Promise((resolve) => setTimeout(resolve, 600_000));
  }
  rmSync(tried, { force: true });
  process.exit(0);
}
if (process.env.FAKE_AGENT_LOG) {
  appendFileSync(
    process.env.FAKE_AGENT_LOG,
    `${JSON.stringify({ pid: process.pid })}\n`,
  );
}

let model = argValue(args, "--model", "fake-claude");
let effort = argValue(args, "--effort", "medium");
let mode = argValue(args, "--permission-mode", "default");
const flags = JSON.parse(argValue(args, "--settings", "{}"));
effort = flags.effortLevel ?? effort;
let totalCost = 0;
let remoteControlSessions = 0;
const costPerTurn = Number(process.env.FAKE_AGENT_COST ?? 0.01);
if (!Number.isFinite(costPerTurn) || costPerTurn < 0) {
  throw new Error("FAKE_AGENT_COST must be a finite non-negative number");
}
const resume = argValue(args, "--resume");
const transcript = new Transcript(
  "claude",
  resume || argValue(args, "--session-id"),
  !!resume,
);
const session_id = transcript.id;
let active = null;
let nextCompaction;
const queue = [];
const pending = new Map();
const jobs = new Map();
const peerDir = process.env.FAKE_AGENT_PEER_DIR ?? join(tmpdir(), "fake-agent-peers");
let peerWatcher;
mkdirSync(peerDir, { recursive: true });
for (const name of readdirSync(peerDir)) {
  if (!/^peer-.*\.json(?:\.writing|\.claimed-\d+)?$/.test(name)) {
    continue;
  }
  const file = join(peerDir, name);
  try {
    if (Date.now() - statSync(file).mtimeMs > 10 * 60_000) {
      unlinkSync(file);
    }
  } catch (error) {
    if (error.code !== "ENOENT") {
      throw error;
    }
  }
}
const startupScenario = scenarioFor();
const startup =
  startupScenario.name === "slow-start"
    ? delay(startupScenario.secs)
    : Promise.resolve();

function remoteControlInitializeFields() {
  const mode = process.env.FAKE_CLAUDE_REMOTE_CONTROL ?? "off";
  if (mode === "unavailable") {
    return {
      remote_control_available: false,
      remote_control_auto_enable: false,
    };
  }
  if (mode === "auto") {
    return {
      remote_control_available: true,
      remote_control_auto_enable: true,
    };
  }
  return { remote_control_available: true, remote_control_auto_enable: false };
}

const emit = createWire(async (frame) => {
  if (
    frame.type !== "user" &&
    !(
      frame.type === "control_request" &&
      ["interrupt", "stop_task"].includes(frame.request?.subtype)
    )
  ) {
    await startup;
  }
  if (frame.type === "control_response") {
    pending.get(frame.response?.request_id)?.(frame.response?.response ?? {});
    return;
  }
  if (frame.type === "control_request") {
    const request = frame.request ?? {};
    let response = {};
    if (request.subtype === "set_model") {
      model = request.model ?? model;
      response = { model };
      emit({
        type: "user",
        session_id,
        message: {
          role: "user",
          content: `<local-command-stdout>Set model to ${model}</local-command-stdout>`,
        },
      });
    } else if (request.subtype === "apply_flag_settings") {
      Object.assign(flags, request.settings);
      if ("effortLevel" in (request.settings ?? {})) {
        effort = flags.effortLevel ?? "medium";
      }
      response = { settings: flags };
    } else if (request.subtype === "set_permission_mode") {
      mode = request.mode ?? mode;
      response = { mode };
    } else if (request.subtype === "get_context_usage") {
      response = { ...CLAUDE_USAGE, context_window: 200000 };
    } else if (request.subtype === "remote_control") {
      if (request.enabled) {
        remoteControlSessions += 1;
        response = {
          session_url: `https://claude.ai/code/session_fake${remoteControlSessions}`,
        };
      }
    } else if (request.subtype === "stop_task") {
      const controller = jobs.get(request.task_id);
      if (controller) {
        controller.abort();
        jobs.delete(request.task_id);
        emit({
          type: "system",
          subtype: "task_notification",
          session_id,
          task_id: request.task_id,
          status: "stopped",
          summary: "Fake background shell stopped",
        });
        backgroundList();
      }
    } else if (request.subtype === "interrupt") {
      if (active && !active.deaf) {
        active.controller.abort();
      }
      response = {
        still_queued: queue
          .filter((turn) => !turn.origin)
          .map((turn) => turn.prompt),
      };
    } else if (
      request.subtype === "initialize" ||
      request.subtype === "list_models"
    ) {
      // The started model plus the two the smoke scripts switch between.
      const catalog = [
        { value: model, displayName: model },
        { value: "claude-sonnet-5", displayName: "Sonnet 5" },
        { value: "claude-opus-5-5", displayName: "Opus 5.5" },
      ].filter(
        (entry, index, all) =>
          all.findIndex((other) => other.value === entry.value) === index,
      );
      response = {
        models: catalog.map((entry) => ({
          ...entry,
          description: `Scripted agent; effort=${effort}`,
          supportsEffort: true,
          supportedEffortLevels: ["low", "medium", "high", "xhigh", "max"],
        })),
        model,
        effort,
        ...remoteControlInitializeFields(),
      };
    }
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: frame.request_id, response },
    });
    if (request.subtype === "initialize") {
      init();
    }
    return;
  }
  if (frame.type === "user") {
    // A resumed Claude is given messages again in case it never saw them. This
    // one saved them before it was killed, so like Claude it leaves them be.
    const content = frame.message?.content;
    const again = Array.isArray(content)
      ? content.findIndex((block) => block.text?.startsWith("The messages below may not have reached you."))
      : -1;
    queue.push({ prompt: userText(again < 0 ? content : content.slice(0, again)) });
    pump();
    return;
  }
  emit({
    type: "system",
    subtype: "status",
    session_id,
    status: `Unsupported input: ${frame.type}`,
  });
});

function init() {
  emit({
    type: "system",
    subtype: "init",
    session_id,
    model,
    effort,
    permissionMode: mode,
    tools: ["Bash", "Write", "AskUserQuestion", "SendMessage"],
    mcp_servers: [],
    cwd: process.cwd(),
  });
}

function event(event) {
  emit({ type: "stream_event", session_id, parent_tool_use_id: null, event });
}

function assistant(content, id = uniqueId("message")) {
  emit({
    type: "assistant",
    session_id,
    parent_tool_use_id: null,
    message: { id, role: "assistant", model, content, usage: CLAUDE_USAGE },
  });
}

function tool(name, input) {
  const id = uniqueId("tool");
  const messageId = uniqueId("message");
  const block = { type: "tool_use", id, name, input };
  event({
    type: "message_start",
    message: { id: messageId, role: "assistant", model },
  });
  event({
    type: "content_block_start",
    index: 0,
    content_block: { ...block, input: {} },
  });
  event({
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: JSON.stringify(input) },
  });
  event({ type: "content_block_stop", index: 0 });
  assistant([block], messageId);
  event({ type: "message_stop" });
  return id;
}

function toolResult(id, content, is_error = false) {
  emit({
    type: "user",
    session_id,
    parent_tool_use_id: null,
    message: {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: id, content, is_error }],
    },
  });
}

function peerSend(to, body) {
  const toolId = tool("SendMessage", { to, message: body });
  const id = uniqueId("peer");
  const file = join(peerDir, `${id}.json`);
  const packet = { id, fromPid: process.pid, name: `fake-${process.pid}`, body };
  writeFileSync(`${file}.writing`, JSON.stringify(packet));
  renameSync(`${file}.writing`, file);
  toolResult(toolId, JSON.stringify({ success: true, message: "Message sent" }));
}

function checkPeers() {
  if (active || queue.length) {
    return;
  }
  for (const file of readdirSync(peerDir)) {
    if (!file.startsWith("peer-") || !file.endsWith(".json")) {
      continue;
    }
    const path = join(peerDir, file);
    const claimed = `${path}.claimed-${process.pid}`;
    let packet;
    try {
      packet = JSON.parse(readFileSync(path, "utf8"));
      if (packet.fromPid === process.pid) {
        continue;
      }
      // Readers may see the same packet. Only the first rename can succeed.
      renameSync(path, claimed);
    } catch (error) {
      if (error.code === "ENOENT" || error instanceof SyntaxError) {
        continue;
      }
      throw error;
    }
    unlinkSync(claimed);
    const { id, fromPid, name, body } = packet;
    const from = `uds:/tmp/cc-socks/${fromPid}.sock`;
    const origin = { kind: "peer", from, verifiedPeerPid: fromPid, name, body, msg_id: id };
    const prompt = `Another Claude session sent a message:\n<cross-session-message from="${from}" from-name="${name}">\n${body}\n</cross-session-message>`;
    queue.push({ prompt, origin });
    pump();
    return;
  }
}

function backgroundList() {
  emit({
    type: "system",
    subtype: "background_tasks_changed",
    session_id,
    tasks: [...jobs.keys()].map((task_id) => ({
      task_id,
      task_type: "local_bash",
      description: "Fake background shell",
    })),
  });
}

function pump() {
  if (active || !queue.length) {
    return;
  }
  const turn = {
    ...queue.shift(),
    controller: new AbortController(),
    text: "",
  };
  if (!turn.origin && turn.prompt.trim() === "/compact") {
    turn.compaction = nextCompaction ?? {};
    nextCompaction = undefined;
    turn.deaf = turn.compaction.deaf;
  } else {
    turn.deaf = !turn.origin && scenarioFor(turn.prompt).name === "deaf";
  }
  active = turn;
  void run(turn)
    .catch(fatal)
    .finally(() => {
      active = null;
      peerWatcher ??= setInterval(checkPeers, 250).unref();
      pump();
    });
}

async function run(turn) {
  const { signal } = turn.controller;
  let status = "completed";
  let error;
  let scenario;
  async function say(text, seconds = 1, longSeconds, hang = false) {
    signal.throwIfAborted();
    const id = uniqueId("message");
    let complete = "";
    event({ type: "message_start", message: { id, role: "assistant", model } });
    event({
      type: "content_block_start",
      index: 0,
      content_block: { type: "text", text: "" },
    });
    const delta = (text) => {
      complete += text;
      turn.text += text;
      event({
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      });
    };
    if (longSeconds !== undefined) {
      await longStream(longSeconds, signal, delta);
    } else {
      await stream(text, seconds, signal, delta);
    }
    if (hang) {
      await waitForAbort(signal);
    }
    event({ type: "content_block_stop", index: 0 });
    assistant([{ type: "text", text: complete }], id);
    event({
      type: "message_delta",
      delta: { stop_reason: "end_turn" },
      usage: CLAUDE_USAGE,
    });
    event({ type: "message_stop" });
  }
  async function ask(name, input) {
    signal.throwIfAborted();
    const tool_use_id = tool(name, input);
    const request_id = uniqueId("permission");
    const response = await pendingReply(pending, request_id, signal, () => {
      emit({
        type: "control_request",
        request_id,
        request: {
          subtype: "can_use_tool",
          tool_name: name,
          tool_use_id,
          input,
        },
      });
    });
    if (name === "Bash" && response.behavior === "allow") {
      turn.approvedTool = tool_use_id;
    } else {
      toolResult(
        tool_use_id,
        response.behavior === "allow"
          ? JSON.stringify(response.updatedInput ?? input)
          : "Permission denied",
        response.behavior !== "allow",
      );
    }
    return response;
  }
  try {
    await abortable(startup, signal);
    scenario = scenarioFor(turn.origin ? "" : turn.prompt);
    if (scenario.name === "slow-start" && scenario.explicit) {
      await delay(scenario.secs, signal);
    }
    init();
    if (turn.origin?.kind === "peer") {
      emit({
        type: "user",
        session_id,
        isMeta: true,
        origin: turn.origin,
        message: { role: "user", content: turn.prompt },
      });
      await say(`Got message: ${turn.origin.body}`, 0);
    } else if (turn.origin) {
      await say("Job finished.", 0, undefined, turn.wake === "hang");
      if (turn.wake === "limit") status = "limit";
    } else if (turn.compaction) {
      await waitForCompaction(turn.compaction, signal);
      emit({ type: "system", subtype: "compact_boundary", session_id });
    } else {
      if (scenario.name === "compact") nextCompaction = scenario;
      status = await play(scenario, {
        signal,
        prompt: turn.prompt,
        describe: () => transcript.describe(model, effort),
        previousUser: () => transcript.previousUser(),
        fullAccess: () =>
          mode === "bypassPermissions" ||
          args.includes("--dangerously-skip-permissions"),
        say,
        peerSend,
        cutOff: (kind) => {
          if (kind === "killed") {
            transcript.save({ user: turn.prompt, assistant: turn.text, status: "interrupted", model, effort });
            process.kill(process.pid, "SIGKILL");
          }
          return "dropped";
        },
        hang: () => say("Waiting for interrupt.\n", 0, undefined, true),
        long: (secs) => say("", 0, secs),
        shell: async (secs) => {
          const id =
            turn.approvedTool ??
            tool("Bash", {
              command: SHELL_COMMAND,
              description: "Fake shell",
              timeout: Math.max(1000, secs * 1000 + 1000),
            });
          await delay(secs, signal);
          toolResult(id, SHELL_OUTPUT);
        },
        shellEdit: async (command, capture, run) => {
          signal.throwIfAborted();
          const id = tool("Bash", { command, description: "Fake shell edit" });
          if (typeof run === "function") {
            const done = run();
            toolResult(id, done.output ?? "");
            return done;
          }
          if (capture) {
            const done = runShellCapture(command);
            toolResult(id, `${done.stdout}${done.stderr}`);
            return done;
          }
          toolResult(id, runShell(command));
        },
        edit: async (path) => {
          signal.throwIfAborted();
          const id = tool("Write", { file_path: path, content: FILE_CONTENT });
          const file = editFile(path);
          toolResult(id, `File written: ${file}`);
        },
        checklist: async (input) => {
          signal.throwIfAborted();
          const id = tool("mcp__side-checklist__checklist", input);
          toolResult(id, "ok");
        },
        approve: async (command = SHELL_COMMAND) =>
          (
            await ask("Bash", {
              command,
              description: "Fake shell",
            })
          ).behavior === "allow",
        question: async () => {
          const response = await ask("AskUserQuestion", {
            questions: [
              {
                question: QUESTION,
                header: "Color",
                multiSelect: false,
                options: OPTIONS,
              },
            ],
          });
          return response.updatedInput?.answers?.[QUESTION] ?? "skipped";
        },
        background: async (secs, wake) => {
          const tool_use_id = tool("Bash", {
            command: SHELL_COMMAND,
            run_in_background: true,
            description: "Fake background shell",
          });
          const task_id = uniqueId("job");
          const controller = new AbortController();
          jobs.set(task_id, controller);
          backgroundList();
          emit({
            type: "system",
            subtype: "task_started",
            session_id,
            task_id,
            tool_use_id,
            task_type: "local_bash",
            description: "Fake background shell",
            is_backgrounded: true,
          });
          toolResult(
            tool_use_id,
            `Command running in background with ID: ${task_id}`,
          );
          // Start the job's completion clock after this foreground result.
          turn.background = () => {
            void delay(secs, controller.signal)
              .then(() => {
                jobs.delete(task_id);
                emit({
                  type: "system",
                  subtype: "task_updated",
                  session_id,
                  task_id,
                  patch: { status: "completed" },
                });
                emit({
                  type: "system",
                  subtype: "task_notification",
                  session_id,
                  task_id,
                  tool_use_id,
                  status: "completed",
                  summary: SHELL_OUTPUT.trim(),
                });
                backgroundList();
                queue.push({
                  prompt: "",
                  origin: { kind: "task-notification", task_id },
                  wake,
                });
                pump();
              })
              .catch((error) => {
                if (!controller.signal.aborted) {
                  fatal(error);
                }
              });
          };
        },
      });
    }
  } catch (caught) {
    status = signal.aborted ? "interrupted" : "failed";
    error = caught.message;
  }
  // As Claude Code 2.1 reports it: subtype "success" with an error flag.
  const dropped = status === "dropped";
  if (dropped) {
    status = "completed";
    turn.text = "API Error: Connection lost mid-response. The response above may be incomplete.";
    emit({
      type: "assistant",
      session_id,
      parent_tool_use_id: null,
      is_api_error_message: true,
      error: "server_error",
      api_error: "connection_failed",
      message: {
        id: uniqueId("message"),
        role: "assistant",
        model: "<synthetic>",
        content: [{ type: "text", text: turn.text }],
      },
    });
  }
  const limited = status === "limit";
  if (limited) {
    emit({
      type: "rate_limit_event",
      session_id,
      rate_limit_info: {
        status: "rejected",
        rateLimitType: "five_hour",
        resetsAt: limitResetAt(scenario.reset),
        isUsingOverage: false,
      },
    });
    status = "failed";
    error = "You've hit your usage limit";
  }
  transcript.save({
    user: turn.prompt,
    assistant: turn.text,
    status,
    model,
    effort,
    ...(turn.origin ? { origin: turn.origin } : {}),
  });
  totalCost += costPerTurn;
  emit({
    type: "result",
    session_id,
    subtype: status === "completed" ? "success" : "error_during_execution",
    is_error: dropped || status !== "completed",
    ...(dropped ? { terminal_reason: "api_error" } : {}),
    result: limited ? error : turn.text,
    num_turns: 1,
    queued_turn_count: queue.filter((queued) => !queued.origin).length,
    ...(turn.origin ? { origin: turn.origin } : {}),
    ...(status === "interrupted"
      ? {
          terminal_reason: "aborted_streaming",
          errors: ["Interrupted by user"],
        }
      : error
        ? { errors: [error] }
        : {}),
    duration_ms: 1000,
    duration_api_ms: 0,
    total_cost_usd: totalCost,
    usage: CLAUDE_USAGE,
    modelUsage: {
      [model]: {
        contextWindow: 200000,
        inputTokens: 100,
        outputTokens: 20,
        cacheReadInputTokens: 40,
        costUSD: 0,
      },
    },
  });
  turn.background?.();
}

#!/usr/bin/env node
import {
  argValue,
  CODEX_USAGE,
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
  writeLine,
} from "./scenarios.mjs";

const args = process.argv.slice(2);
if (args.includes("--version") || args.includes("-v")) {
  printVersion("codex-cli 0.154.0 (fake-agent)");
  process.exit(0);
}

function config(key) {
  for (let i = 0; i < args.length; i++) {
    if (
      (args[i] === "-c" || args[i] === "--config") &&
      args[i + 1]?.startsWith(`${key}=`)
    ) {
      return args[i + 1].slice(key.length + 1).replace(/^"(.*)"$/, "$1");
    }
  }
}

const defaultModel = argValue(args, "--model", config("model") ?? "fake-codex");
const defaultEffort = argValue(
  args,
  "--effort",
  config("model_reasoning_effort") ?? "medium",
);
const threads = new Map();
const pending = new Map();
let serverRequestId = 100000;
const startupScenario = scenarioFor();
const startup =
  startupScenario.name === "slow-start"
    ? delay(startupScenario.secs)
    : Promise.resolve();
const emit = createWire(async (frame) => {
  if (frame.method !== "turn/interrupt") {
    await startup;
  }
  if (!frame.method && frame.id !== undefined) {
    pending.get(frame.id)?.(
      frame.error ? { error: frame.error } : (frame.result ?? {}),
    );
    return;
  }
  if (frame.id === undefined) {
    return;
  }
  const params = frame.params ?? {};
  const respond = (result) => emit({ id: frame.id, result });
  const reject = (message, code = -32600) =>
    emit({ id: frame.id, error: { code, message } });
  if (frame.method === "initialize") {
    respond({
      userAgent: "fake-codex/0.154.0",
      platformFamily: "unix",
      platformOs: process.platform,
      model: defaultModel,
      effort: defaultEffort,
    });
    return;
  }
  // Model discovery: one signed-in account and the one fake model.
  if (frame.method === "account/read") {
    respond({ account: { type: "chatgpt" }, requiresOpenaiAuth: true });
    return;
  }
  // Usage bars (slot 11b): a meter-only folder reads 70% used, others 30%.
  if (frame.method === "account/rateLimits/read") {
    const meter = /meter-/.test(process.env.CODEX_HOME ?? "");
    respond({
      rateLimits: {
        primary: {
          usedPercent: meter ? 70 : 30,
          windowDurationMins: 300,
          resetsAt: Math.floor(Date.now() / 1000) + 3 * 3600,
        },
        secondary: {
          usedPercent: meter ? 40 : 10,
          windowDurationMins: 10080,
          resetsAt: Math.floor(Date.now() / 1000) + 4 * 86400,
        },
      },
    });
    return;
  }
  if (frame.method === "model/list") {
    respond({
      data: [{
        model: defaultModel,
        displayName: "Fake Codex",
        isDefault: true,
        supportedReasoningEfforts: [
          { reasoningEffort: "low" },
          { reasoningEffort: "medium" },
          { reasoningEffort: "high" },
        ],
        defaultReasoningEffort: "medium",
      }],
      nextCursor: null,
    });
    return;
  }
  if (frame.method === "thread/start" || frame.method === "thread/resume") {
    const resume = frame.method === "thread/resume";
    if (resume && threads.get(params.threadId)?.active) {
      reject("Thread already has an active turn");
      return;
    }
    try {
      const transcript = new Transcript(
        "codex",
        resume ? params.threadId : undefined,
        resume,
      );
      const previous = transcript.turns.at(-1);
      const thread = {
        transcript,
        model: params.model ?? previous?.model ?? defaultModel,
        effort: params.effort ?? previous?.effort ?? defaultEffort,
        approvalPolicy:
          params.approvalPolicy ?? config("approval_policy") ?? "on-request",
        sandboxPolicy: params.sandboxPolicy ?? {
          type:
            params.sandbox === "danger-full-access"
              ? "dangerFullAccess"
              : "readOnly",
        },
        active: null,
      };
      threads.set(transcript.id, thread);
      const description = {
        id: transcript.id,
        turns: [],
        model: thread.model,
        effort: thread.effort,
      };
      respond({
        thread: description,
        model: thread.model,
        reasoningEffort: thread.effort,
        approvalPolicy: thread.approvalPolicy,
      });
      notify("thread/started", { thread: description });
    } catch (error) {
      reject(`thread not found: ${params.threadId} (${error.message})`);
    }
    return;
  }
  const thread = threads.get(params.threadId);
  if (!thread) {
    reject(`thread not found: ${params.threadId}`);
    return;
  }
  if (frame.method === "thread/compact/start") {
    if (thread.active) {
      reject("A turn is already in progress for this thread");
      return;
    }
    const armed = thread.nextCompaction;
    thread.nextCompaction = undefined;
    const id = uniqueId("compact");
    const controller = new AbortController();
    thread.active = { id, controller, deaf: armed?.deaf };
    const threadId = params.threadId;
    respond({});
    notify("turn/started", { threadId, turn: { id, status: "inProgress" } });
    try {
      await waitForCompaction(armed, controller.signal);
      notify("turn/completed", { threadId, turn: { id, status: "completed" } });
    } catch (error) {
      if (!controller.signal.aborted) throw error;
      notify("turn/aborted", { threadId, turn: { id, status: "interrupted" } });
    } finally {
      thread.active = null;
    }
  } else if (frame.method === "turn/start") {
    if (thread.active) {
      reject("A turn is already in progress for this thread");
      return;
    }
    if (scenarioFor(userText(params.input)).name === "fail-start") {
      reject("codex failed to start");
      return;
    }
    const settings = params.collaborationMode?.settings;
    thread.model = params.model ?? settings?.model ?? thread.model;
    thread.effort =
      params.effort ?? settings?.reasoning_effort ?? thread.effort;
    thread.approvalPolicy = params.approvalPolicy ?? thread.approvalPolicy;
    thread.sandboxPolicy = params.sandboxPolicy ?? thread.sandboxPolicy;
    const turn = {
      id: uniqueId("turn"),
      controller: new AbortController(),
      prompt: userText(params.input),
      text: "",
      steers: [],
      item: null,
      deaf: scenarioFor(userText(params.input)).name === "deaf",
    };
    thread.active = turn;
    respond({
      turn: { id: turn.id, status: "inProgress", items: [], error: null },
    });
    for (const wake of thread.turnWaiters?.splice(0) ?? []) {
      wake();
    }
    void run(thread, turn)
      .catch(fatal)
      .finally(() => {
        thread.active = null;
      });
  } else if (frame.method === "turn/interrupt") {
    if (!thread.active || thread.active.id !== params.turnId) {
      reject("No matching active turn to interrupt");
      return;
    }
    if (!thread.active.deaf) {
      thread.active.controller.abort();
    }
    respond({});
  } else if (frame.method === "turn/steer") {
    if (
      !thread.active?.steers ||
      thread.active.controller.signal.aborted ||
      thread.active.id !== params.expectedTurnId
    ) {
      reject("No matching active turn to steer");
      return;
    }
    thread.active.steers.push(userText(params.input));
    respond({ turnId: thread.active.id });
  } else {
    reject(`Unsupported method: ${frame.method}`, -32601);
  }
});

function notify(method, params) {
  emit({ method, params });
}

async function run(thread, turn) {
  const threadId = thread.transcript.id;
  const turnId = turn.id;
  const { signal } = turn.controller;
  const base = { threadId, turnId };
  const scenario = scenarioFor(turn.prompt);
  if (scenario.name === "compact") thread.nextCompaction = scenario;
  let status = "completed";
  let error = null;
  const describe = () =>
    thread.transcript.describe(thread.model, thread.effort);
  function itemEvent(method, item) {
    notify(method, { ...base, item });
  }
  async function say(text, seconds = 1, longSeconds, hang = false) {
    signal.throwIfAborted();
    const item = {
      id: uniqueId("message"),
      type: "agentMessage",
      text: "",
    };
    itemEvent("item/started", item);
    const delta = (text) => {
      item.text += text;
      turn.text += text;
      notify("item/agentMessage/delta", {
        ...base,
        itemId: item.id,
        delta: text,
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
    itemEvent("item/completed", item);
  }
  function shellStart(command = SHELL_COMMAND) {
    signal.throwIfAborted();
    const item = {
      id: uniqueId("command"),
      type: "commandExecution",
      command,
      cwd: process.cwd(),
      status: "inProgress",
      aggregatedOutput: "",
      exitCode: null,
    };
    turn.item = item;
    itemEvent("item/started", item);
    return item;
  }
  function finishItem(item, status = "completed") {
    item.status = status;
    itemEvent("item/completed", item);
    turn.item = null;
  }
  async function request(method, params) {
    const id = ++serverRequestId;
    return pendingReply(pending, id, signal, () =>
      emit({ id, method, params: { ...base, ...params } }),
    );
  }
  try {
    if (scenario.name === "slow-start" && scenario.explicit) {
      await delay(scenario.secs, signal);
    }
    notify("turn/started", {
      threadId,
      turn: { id: turnId, status: "inProgress", items: [], error: null },
    });
    if (scenario.name === "garbage") {
      await say("Before garbage.\n", 0);
      writeLine("this is deliberately not JSON");
      notify("unknown/fakeNotification", base);
    }
    status = await play(scenario, {
      codex: true,
      signal,
      prompt: turn.prompt,
      describe,
      fullAccess: () =>
        thread.approvalPolicy === "never" ||
        thread.sandboxPolicy.type === "dangerFullAccess",
      say,
      plan: (text) => {
        signal.throwIfAborted();
        itemEvent("item/completed", { id: uniqueId("plan"), type: "plan", text });
      },
      hang: () => say("Waiting for interrupt.\n", 0, undefined, true),
      long: (secs) => say("", 0, secs),
      shell: async (secs) => {
        const item = turn.item ?? shellStart();
        notify("item/commandExecution/outputDelta", {
          ...base,
          itemId: item.id,
          delta: "fake shell started\n",
        });
        await delay(secs, signal);
        item.aggregatedOutput = `fake shell started\n${SHELL_OUTPUT}`;
        notify("item/commandExecution/outputDelta", {
          ...base,
          itemId: item.id,
          delta: SHELL_OUTPUT,
        });
        item.exitCode = 0;
        finishItem(item);
      },
      shellEdit: async (command, capture, run) => {
        const item = shellStart(command);
        if (typeof run === "function") {
          const done = run();
          item.aggregatedOutput = done.output ?? "";
          item.exitCode = done.opened === false ? 1 : 0;
          finishItem(item);
          return done;
        }
        if (capture) {
          const done = runShellCapture(command);
          item.aggregatedOutput = `${done.stdout}${done.stderr}`;
          item.exitCode = done.status;
          finishItem(item);
          return done;
        }
        item.aggregatedOutput = runShell(command);
        item.exitCode = 0;
        finishItem(item);
      },
      edit: async (path) => {
        signal.throwIfAborted();
        const diff = `*** Begin Patch\n*** Add File: ${path}\n+${FILE_CONTENT}*** End Patch\n`;
        const item = {
          id: uniqueId("edit"),
          type: "fileChange",
          status: "inProgress",
          changes: [{ path, kind: { type: "add" }, diff }],
        };
        turn.item = item;
        itemEvent("item/started", item);
        editFile(path);
        notify("item/fileChange/patchUpdated", {
          ...base,
          itemId: item.id,
          changes: item.changes,
        });
        finishItem(item);
      },
      approve: async (command) => {
        const item = shellStart(command);
        const reply = await request("item/commandExecution/requestApproval", {
          itemId: item.id,
          command: item.command,
          cwd: item.cwd,
          reason: "Run the fake shell?",
        });
        const allowed =
          reply.decision === "accept" || reply.decision === "acceptForSession";
        if (!allowed) {
          finishItem(item, "declined");
        }
        return allowed;
      },
      question: async () => {
        const reply = await request("item/tool/requestUserInput", {
          itemId: uniqueId("question"),
          questions: [
            {
              id: "color",
              header: "Color",
              question: QUESTION,
              isOther: true,
              isSecret: false,
              options: OPTIONS,
            },
          ],
        });
        return reply.answers?.color?.answers?.join(", ") || "skipped";
      },
      background: async () => {
        throw new Error("background is a Claude-only scenario");
      },
    });
    // A steer is part of this turn, including when more steers arrive while
    // the acknowledgement itself is streaming.
    for (const prompt of turn.steers) {
      await say(`Steered message: ${prompt}. ${describe()}\n`);
    }
  } catch (caught) {
    status = signal.aborted ? "interrupted" : "failed";
    if (status === "failed") {
      error = { message: caught.message };
    }
    if (turn.item) {
      // Codex reports a cancelled tool item as failed; the turn itself stays
      // interrupted. The app maps any other item status to completed.
      finishItem(turn.item, "failed");
    }
  }
  if (status === "limit") {
    status = "failed";
    error = {
      message: "Usage limit reached",
      codexErrorInfo: "usageLimitExceeded",
    };
    notify("account/rateLimits/updated", {
      rateLimits: {
        primary: {
          usedPercent: 100,
          windowDurationMins: 300,
          resetsAt: limitResetAt(scenario.reset),
        },
      },
    });
    notify("error", { ...base, error, willRetry: false });
  }
  thread.transcript.save({
    user: turn.prompt,
    steers: turn.steers,
    assistant: turn.text,
    status,
    model: thread.model,
    effort: thread.effort,
  });
  const total = Object.fromEntries(
    Object.entries(CODEX_USAGE).map(([key, value]) => [
      key,
      value * thread.transcript.turns.length,
    ]),
  );
  notify("thread/tokenUsage/updated", {
    ...base,
    tokenUsage: {
      last: scenario.context
        ? { ...CODEX_USAGE, totalTokens: scenario.context }
        : CODEX_USAGE,
      total,
      modelContextWindow: 200000,
    },
  });
  notify("turn/completed", {
    threadId,
    turn: { id: turnId, status, error, items: [] },
  });
  if (scenario.name === "double-complete" || scenario.name === "late") {
    // Detached: deliver the obsolete frame once the next turn has started
    // (or after 1 s of real time when no next turn comes).
    const nextTurn = new Promise((resolve) => {
      (thread.turnWaiters ??= []).push(resolve);
      setTimeout(resolve, 1000);
    });
    void nextTurn.then(() => {
      if (scenario.name === "double-complete") {
        notify("turn/completed", {
          threadId,
          turn: { id: turnId, status, error, items: [] },
        });
      } else {
        notify("item/agentMessage/delta", {
          ...base,
          itemId: `late-${turnId}`,
          delta: "OLD TURN LATE TEXT",
        });
      }
    }).catch(fatal);
  }
}

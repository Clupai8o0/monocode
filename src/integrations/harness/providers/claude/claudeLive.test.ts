import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvent } from "../../core/apply";
import {
  __resetRemoteControlStore,
  remoteControlActive,
  remoteControlState,
  setRemoteControlWanted,
} from "../../../../fork/remoteControl/remoteControlStore";
import { newSession } from "../../../../features/sessions/model/session";
import { latestTurnNeedsHarnessLogin } from "../../core/authSupport";
import {
  foldableWork,
  foldedBlocks,
  groupTurnItems,
  workSummaryLine,
  groupMonoTurnItems,
} from "../../../../features/sessions/model/transcriptActivity";

const sent: string[] = [];
const spawned: string[][] = [];
let onLine: ((line: string) => void) | undefined;
let onExit: ((code?: number | null) => void) | undefined;
const writeChild = vi.fn(async (_id: string, line: string) => {
  sent.push(line);
});

vi.mock("../../core/child", () => ({
  resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
  spawnChild: async (_id: string, _path: string, args: string[]) => {
    spawned.push(args);
  },
  killChild: async () => undefined,
  unwatchChild: () => undefined,
  watchChild: (
    _id: string,
    line: (l: string) => void,
    exit: (code?: number | null) => void,
  ) => {
    onLine = line;
    onExit = exit;
  },
  writeChild,
}));

const {
  bindClaudeSession,
  cancelClaudeTurn,
  compactClaudeContext,
  respondClaudeApproval,
  respondClaudeQuestion,
  restoreClaudeTaskLists,
  sendClaudeTurn,
  takeOverRemoteTurn,
  setClaudeRemoteControl,
  steerClaudeTurn,
  stopClaudeSession,
  __claudeTestReset,
} = await import("./claude");
const { sanitizeSessionForPersist } = await import("../../../../features/sessions/data/sessionStore");
import type { HarnessEvent } from "../../core/types";
import type { RuntimeMode, TurnIntent } from "../../../../features/sessions/model/session";

function parse() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function emit(rec: Record<string, unknown>) {
  onLine!(JSON.stringify(rec));
}

describe("file delivery", () => {
  it("keeps delivery links separate from prose before and after the tool", async () => {
    const { events, turn } = await startTurn("delivery-boundaries");
    emit({
      type: "assistant",
      message: {
        content: [
          { type: "text", text: "Here is the preview." },
          {
            type: "tool_use",
            id: "delivery",
            name: "SendUserFile",
            input: { files: ["/tmp/preview.html"] },
          },
        ],
      },
    });
    emit({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "delivery",
            content: "1 file delivered to user.",
          },
        ],
      },
    });
    emit({ type: "assistant", message: { content: [{
      type: "tool_use", id: "after-delivery", name: "Bash", input: { command: "echo checking" },
    }] } });
    emit({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "after-delivery", content: "checking" }] } });
    emit({
      type: "stream_event",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "Try each version." },
      },
    });
    emit({
      type: "assistant",
      message: { content: [{ type: "text", text: "Try each version." }] },
    });
    emit({ type: "result", subtype: "success" });
    await turn;
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      session.blocks
        .filter((block) => block.role === "assistant")
        .map((block) => block.text),
    ).toEqual([
      "Here is the preview.\n\n[preview.html](</tmp/preview.html>)",
      "Try each version.",
    ]);
    const saved = sanitizeSessionForPersist(session);
    expect(saved.blocks.some((block) => block.fileDelivery)).toBe(true);
    for (const items of [groupTurnItems(saved.blocks), groupMonoTurnItems(saved.blocks, { live: true })]) {
      expect(items.some((item) => item.type === "block" && item.block.fileDelivery)).toBe(true);
      const fold = foldableWork(items);
      expect(fold ? foldedBlocks(items, fold).some((block) => block.fileDelivery) : false).toBe(false);
    }
  });

  it.each([false, true])(
    "keeps successful deliveries visible (error=%s)",
    async (isError) => {
      const { events, turn } = await startTurn(`delivery-${isError}`);
      emit({
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "delivery",
              name: "SendUserFile",
              input: {
                files: ["/tmp/flower plan.html"],
                caption: "Four versions",
              },
            },
          ],
        },
      });
      const result = {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "delivery",
              is_error: isError,
              content: isError
                ? "Delivery failed"
                : "1 file delivered to user.",
            },
          ],
        },
      };
      emit(result);
      emit(result);
      emit({ type: "result", subtype: "success" });
      await turn;
      const replies = events.filter((event) => event.type === "file.delivered");
      expect(replies).toEqual(
        isError
          ? []
          : [
              {
                type: "file.delivered",
                text: "Four versions\n\n[flower plan.html](</tmp/flower%20plan.html>)",
              },
            ],
      );
      if (!isError) {
        let session = newSession("claude", "/repo");
        for (const event of events) session = applyHarnessEvent(session, event);
        expect(
          session.blocks.some(
            (block) =>
              block.role === "assistant" &&
              block.text.includes("flower%20plan.html"),
          ),
        ).toBe(true);
      }
    },
  );
});

const waitFor = async (pred: () => boolean, label: string) => {
  for (let i = 0; i < 200; i++) {
    if (pred()) return;
    await new Promise((r) => setTimeout(r, 5));
  }
  throw new Error(
    `timed out waiting for ${label}; sent=${JSON.stringify(parse())}`,
  );
};

async function startTurn(
  sessionId: string,
  options: {
    runtimeMode?: RuntimeMode;
    intent?: TurnIntent;
    providerAccountId?: string;
    modelSettings?: Record<string, string>;
  } = {},
) {
  const events: HarnessEvent[] = [];
  const turn = sendClaudeTurn({
    sessionId,
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: options.modelSettings ?? {},
    runtimeMode: options.runtimeMode ?? "supervised",
    intent: options.intent,
    providerAccountId: options.providerAccountId,
    text: "explore the codebase",
    attachments: [],
    onEvent: (event) => events.push(event),
  });

  await waitFor(
    () =>
      parse().some((m) => {
        const request = m.request as Record<string, unknown> | undefined;
        return request?.subtype === "initialize";
      }),
    "initialize",
  );
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: "monocode_1" },
  });
  await waitFor(() => parse().some((m) => m.type === "user"), "user prompt");
  return { events, turn };
}

/** What Claude streams when a finished task wakes it for another turn. */
function emitFollowUpTurn(text: string) {
  emit({ type: "system", subtype: "init", session_id: "sess_1" });
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

/** A subagent Claude ran inline: its report comes back on the parent's stream. */
function emitInlineSubagent(taskId = "t1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_agent",
          name: "Task",
          input: {
            description: "Explore the auth module",
            subagent_type: "explore",
          },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_agent",
    description: "Explore the auth module",
    task_type: "local_agent",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_agent",
          content: "Auth lives in src/auth.",
        },
      ],
    },
  });
}

function emitBackgroundBash(taskId = "b1", options: {
  command?: string;
  outputPath?: string;
  input?: Record<string, unknown>;
} = {}) {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: options.input ?? {
            command: options.command ?? "sleep 30 && echo done",
            run_in_background: true,
          },
        },
      ],
    },
  });
  emit({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [
      {
        task_id: taskId,
        task_type: "local_bash",
        description: "Wait 30 seconds then print done",
      },
    ],
  });
  emit({
    type: "system",
    subtype: "task_started",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    description: "Wait 30 seconds then print done",
    task_type: "local_bash",
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          content: `Command running in background with ID: ${taskId}${
            options.outputPath
              ? `. Output is being written to: ${options.outputPath}. You will be notified when it completes.`
              : ""
          }`,
        },
      ],
    },
  });
  emit({
    type: "stream_event",
    session_id: "sess_1",
    event: {
      type: "content_block_delta",
      index: 0,
      delta: { type: "text_delta", text: "waiting" },
    },
  });
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: { content: [{ type: "text", text: "waiting" }] },
  });
  emit({ type: "result", subtype: "success", session_id: "sess_1" });
}

function emitBashFinished(taskId = "b1") {
  emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: taskId,
    patch: { status: "completed" },
  });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: taskId,
    tool_use_id: "toolu_bash",
    status: "completed",
    summary: 'Background command "sleep 30 && echo done" completed (exit code 0)',
  });
}

function backgroundUpdates(events: HarnessEvent[]): string[][] {
  return events.flatMap((event) =>
    event.type === "background.updated" ? [event.tasks] : [],
  );
}

beforeEach(() => {
  sent.length = 0;
  spawned.length = 0;
  onLine = undefined;
  onExit = undefined;
  writeChild.mockClear();
  __claudeTestReset();
});

afterEach(async () => {
  await stopClaudeSession("s1");
  __claudeTestReset();
});

describe("claude follow-ups sent during a turn", () => {
  async function steer(sessionId: string, text: string) {
    await steerClaudeTurn({
      sessionId,
      text,
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      attachments: [],
      modelSettings: {},
    });
  }

  /** Claude's echo of a message it took from stdin, uuid kept. */
  function emitTaken(text: string) {
    const sentMessage = parse()
      .filter((m) => m.type === "user")
      .reverse()
      .find((m) => {
        const content = (m.message as { content: { text?: string }[] })
          .content;
        return content.some((part) => part.text === text);
      });
    emit({
      type: "user",
      isReplay: true,
      ...(sentMessage?.uuid ? { uuid: sentMessage.uuid } : {}),
      session_id: "sess_1",
      message: { role: "user", content: [{ type: "text", text }] },
    });
  }

  function watch(turn: Promise<void>) {
    const state = { settled: false };
    void turn.then(() => {
      state.settled = true;
    });
    return state;
  }

  const flush = () => new Promise((r) => setTimeout(r, 10));

  it("asks Claude to echo the messages it takes", async () => {
    const { turn } = await startTurn("s1");
    expect(spawned.at(-1)).toContain("--replay-user-messages");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("ends at the result when Claude took the follow-up mid-turn", async () => {
    const { turn } = await startTurn("s1");
    const state = watch(turn);
    await steer("s1", "also do this");
    emitTaken("also do this");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await flush();
    expect(state.settled).toBe(true);
  });

  it("stays open for a follow-up Claude runs as its own turn", async () => {
    const { events, turn } = await startTurn("s1");
    const state = watch(turn);
    await steer("s1", "Setup project");
    // Claude yields before taking it, then runs it next.
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await flush();
    expect(state.settled).toBe(false);

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emitTaken("Setup project");
    emitFollowUpTurn("Setting up now.");
    await flush();
    expect(state.settled).toBe(true);
    expect(
      events.some(
        (event) =>
          event.type === "message.delta" && event.text === "Setting up now.",
      ),
    ).toBe(true);
  });

  it("does not show Claude's echo as a message", async () => {
    const { events, turn } = await startTurn("s1");
    const before = events.length;
    emitTaken("explore the codebase");
    expect(events.length).toBe(before);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("still shows a message from another session marked as a replay", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "user",
      isReplay: true,
      session_id: "sess_1",
      origin: { kind: "peer", name: "Other", body: "hello there" },
      message: { role: "user", content: [{ type: "text", text: "hello there" }] },
    });
    expect(events.some((event) => event.type === "interjection")).toBe(true);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("matches the echo by uuid, not by text", async () => {
    const { turn } = await startTurn("s1");
    const state = watch(turn);
    // Same text as the prompt: the prompt's own echo must not count for it.
    await steer("s1", "explore the codebase");
    emit({
      type: "user",
      isReplay: true,
      session_id: "sess_1",
      uuid: "prompt-uuid",
      message: {
        role: "user",
        content: [{ type: "text", text: "explore the codebase" }],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await flush();
    expect(state.settled).toBe(false);
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emitTaken("explore the codebase");
    emitFollowUpTurn("Done.");
    await flush();
    expect(state.settled).toBe(true);
  });

  it("keeps the turn open past the wait once Claude took the follow-up", async () => {
    const { turn } = await startTurn("s1");
    const state = watch(turn);
    await steer("s1", "slow one");
    vi.useFakeTimers();
    try {
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      emitTaken("slow one");
      await vi.advanceTimersByTimeAsync(60_000);
      expect(state.settled).toBe(false);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(10);
      expect(state.settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("waits again for a follow-up sent while the turn is held", async () => {
    const { turn } = await startTurn("s1");
    const state = watch(turn);
    await steer("s1", "first");
    vi.useFakeTimers();
    try {
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(10_000);
      await steer("s1", "second");
      await vi.advanceTimersByTimeAsync(10_000);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(state.settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the turn go if Claude never takes the follow-up", async () => {
    const { turn } = await startTurn("s1");
    const state = watch(turn);
    await steer("s1", "lost");

    vi.useFakeTimers();
    try {
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(10_000);
      expect(state.settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(state.settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("claude ultracode", () => {
  function launch(args: string[] | undefined) {
    const at = args?.indexOf("--settings") ?? -1;
    const settings =
      at >= 0 ? (JSON.parse(args![at + 1]!) as Record<string, unknown>) : {};
    const effortAt = args?.indexOf("--effort") ?? -1;
    return {
      ultracode: settings.ultracode,
      effort: effortAt >= 0 ? args![effortAt + 1] : undefined,
    };
  }

  it("runs the Ultracode toggle at the chosen effort", async () => {
    const { turn } = await startTurn("s1", {
      modelSettings: { effort: "medium", ultracode: "true" },
    });
    expect(launch(spawned.at(-1))).toEqual({
      ultracode: true,
      effort: "medium",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("still reads a saved Ultracode effort as Extra High", async () => {
    const { turn } = await startTurn("s1", {
      modelSettings: { effort: "ultracode" },
    });
    expect(launch(spawned.at(-1))).toEqual({
      ultracode: true,
      effort: "xhigh",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("leaves Ultracode off by default", async () => {
    const { turn } = await startTurn("s1", {
      modelSettings: { effort: "high" },
    });
    expect(launch(spawned.at(-1))).toEqual({
      ultracode: undefined,
      effort: "high",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude streamed tool inputs", () => {
  it("replaces an empty Shell row with the complete assistant tool input", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_start",
        index: 0,
        content_block: {
          type: "tool_use",
          id: "toolu_shell",
          name: "Bash",
          input: {},
        },
      },
    });
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: {
          type: "input_json_delta",
          partial_json: '{"command":"git status',
        },
      },
    });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_shell",
            name: "Bash",
            input: {
              command: "git status --short",
              description: "Check changes",
            },
          },
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "toolu_shell", content: "clean" },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.updated",
        callId: "toolu_shell",
        title: "git status --short",
        status: "pending",
      }),
    );
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const tool = session.blocks.find(
      (block) => block.tool?.callId === "toolu_shell",
    );
    expect(tool?.text).toBe("git status --short");
    expect(tool?.tool?.status).toBe("completed");
  });
});

describe("claude task tools", () => {
  function emitTaskTool(
    id: string,
    name: string,
    input: Record<string, unknown>,
    result: string,
    providerSessionId = "sess_1",
  ) {
    emit({
      type: "assistant",
      session_id: providerSessionId,
      message: { content: [{ type: "tool_use", id, name, input }] },
    });
    emit({
      type: "user",
      session_id: providerSessionId,
      message: {
        content: [{ type: "tool_result", tool_use_id: id, content: result }],
      },
    });
  }

  it("builds the task list from TaskCreate and TaskUpdate, not subagent rows", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it", description: "Open the PR" },
      "Task #2 created successfully: Ship it",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "in_progress" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_u2",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists).toHaveLength(1);
    expect(lists[0].taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
    ]);
    expect(
      session.blocks.some(
        (block) => block.tool?.kind === "agent" || block.agent !== undefined,
      ),
    ).toBe(false);
  });

  it("keeps earlier tasks updatable after a restart resumes the conversation", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const lists = session.blocks.filter((block) => block.role === "tasks");
    expect(lists.at(-1)?.taskList?.items).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  /** A later turn that must launch a new Claude process. */
  async function restartedTurn(
    events: HarnessEvent[],
    options: {
      intent?: TurnIntent;
      providerAccountId?: string;
      providerSessionId?: string;
    } = {},
  ) {
    const spawnCount = spawned.length;
    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      intent: options.intent,
      providerAccountId: options.providerAccountId,
      text: "finish it",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => spawned.length === spawnCount + 1,
      "replacement Claude process",
    );
    emit({
      type: "system",
      subtype: "init",
      session_id: options.providerSessionId ?? "sess_1",
    });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    return { turn };
  }

  function lastTaskItems(events: HarnessEvent[]) {
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    return session.blocks.filter((block) => block.role === "tasks").at(-1)
      ?.taskList?.items;
  }

  it("shows a TaskUpdate subject rename in the panel", async () => {
    const { events, turn } = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests", description: "Cover the parser" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", subject: "Write parser tests", status: "in_progress" },
      "Updated task #1 subject, status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write parser tests", status: "in_progress" },
    ]);
  });

  it("keeps earlier tasks across a plan to build restart", async () => {
    const first = await startTurn("s1", { intent: "plan" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events, { intent: "build" });
    expect(spawned[1]).toEqual(expect.arrayContaining(["--resume", "sess_1"]));
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  it("keeps earlier tasks after the Claude child exits", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    onExit!(1);

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
    ]);
  });

  it("rehydrates tasks from the persisted panel after an app restart", async () => {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    const restored = first.events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );

    // App restart: all module state is gone; only the saved transcript remains.
    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
    );

    const events: HarnessEvent[] = [...first.events];
    const { turn: second } = await restartedTurn(events);
    expect(spawned.at(-1)).toEqual(
      expect.arrayContaining(["--resume", "sess_1"]),
    );
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Tag release" },
      "Task #3 created successfully: Tag release",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "completed" },
      { id: "2", text: "Ship it", status: "pending" },
      { id: "3", text: "Tag release", status: "pending" },
    ]);
  });

  /** Conversation A: tasks #1 and #2 in sess_1, reduced like the saved transcript. */
  async function conversationWithTasks() {
    const first = await startTurn("s1");
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emitTaskTool(
      "toolu_c2",
      "TaskCreate",
      { subject: "Ship it" },
      "Task #2 created successfully: Ship it",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;
    return first.events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
  }

  /** Conversation B updates A's #1, then creates its own #1. */
  function emitConversationB() {
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
      "sess_2",
    );
    emitTaskTool(
      "toolu_c3",
      "TaskCreate",
      { subject: "Fresh task" },
      "Task #1 created successfully: Fresh task",
      "sess_2",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_2" });
  }

  it("rehydrates the bound conversation's panel past a later conversation's panel", async () => {
    const restored = await conversationWithTasks();
    const lists = [
      ...restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
      {
        key: "claude-tasks",
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Other conversation", status: "pending" as const }],
      },
    ];

    await stopClaudeSession("s1");
    __claudeTestReset();
    bindClaudeSession("s1", "sess_1", "/repo");
    restoreClaudeTaskLists("s1", lists);

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events);
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "2", status: "completed" },
      "Updated task #2 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(lastTaskItems(events)).toEqual([
      { id: "1", text: "Write tests", status: "pending" },
      { id: "2", text: "Ship it", status: "completed" },
    ]);
  });

  it("does not carry tasks to another conversation bound to the same thread", async () => {
    const restored = await conversationWithTasks();
    expect(
      restored.blocks.find((block) => block.role === "tasks")?.taskList
        ?.providerSessionId,
    ).toBe("sess_1");

    await stopClaudeSession("s1");
    bindClaudeSession("s1", "sess_2", "/repo");
    restoreClaudeTaskLists(
      "s1",
      restored.blocks.flatMap((block) =>
        block.taskList ? [block.taskList] : [],
      ),
    );

    const events: HarnessEvent[] = [];
    const { turn } = await restartedTurn(events, { providerSessionId: "sess_2" });
    expect(spawned.at(-1)).toEqual(
      expect.arrayContaining(["--resume", "sess_2"]),
    );
    emitConversationB();
    await turn;

    const updates = events.filter((event) => event.type === "tasks.updated");
    expect(updates).toEqual([
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    ]);
  });

  it("starts a clean task map when Claude reports a different conversation", async () => {
    await conversationWithTasks();

    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "keep going",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().filter((message) => message.type === "user").length > 1,
      "follow-up prompt",
    );
    emitConversationB();
    await turn;

    expect(
      events.filter((event) => event.type === "tasks.updated").at(-1),
    ).toEqual(
      expect.objectContaining({
        providerSessionId: "sess_2",
        items: [{ id: "1", text: "Fresh task", status: "pending" }],
      }),
    );
  });

  it("drops the task map when the conversation cannot resume", async () => {
    const first = await startTurn("s1", { providerAccountId: "work" });
    emitTaskTool(
      "toolu_c1",
      "TaskCreate",
      { subject: "Write tests" },
      "Task #1 created successfully: Write tests",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const events: HarnessEvent[] = [];
    const { turn: second } = await restartedTurn(events, { providerAccountId: "home" });
    expect(spawned.at(-1)).not.toContain("--resume");
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(events.some((event) => event.type === "tasks.updated")).toBe(false);
  });
});

describe("claude assistant message boundaries", () => {
  it("keeps a follow-up paragraph separate and does not replay its snapshot", async () => {
    const { events, turn } = await startTurn("s1");
    const progress = "- update the notes and commit";
    const update =
      "Connect returned an empty file for one image on one post. The catch-up skips it and carries on, and I'll include it in the final tally.";
    for (const text of [progress, update]) {
      emit({
        type: "stream_event",
        session_id: "sess_1",
        event: {
          type: "content_block_delta",
          index: 0,
          delta: { type: "text_delta", text },
        },
      });
      emit({
        type: "assistant",
        session_id: "sess_1",
        message: { content: [{ type: "text", text }] },
      });
    }
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(session.blocks.map((block) => block.text)).toEqual([
      progress,
      update,
    ]);
    expect(events.filter((event) => event.type === "message.delta")).toEqual([
      { type: "message.delta", text: progress },
      { type: "message.delta", text: update },
    ]);
  });
});

describe("claude sign-in failures", () => {
  it("reports an authentication_failed reply as a sign-in error", async () => {
    const { events, turn } = await startTurn("s1");
    const text =
      "Failed to authenticate: OAuth session expired and could not be refreshed";
    emit({
      type: "assistant",
      session_id: "sess_1",
      error: "authentication_failed",
      message: { model: "<synthetic>", content: [{ type: "text", text }] },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      is_error: true,
      result: text,
    });
    await turn;

    expect(events.some((event) => event.type === "message.delta")).toBe(false);
    expect(events.filter((event) => event.type === "session.error")).toEqual([
      { type: "session.error", message: text },
    ]);
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(latestTurnNeedsHarnessLogin(session.blocks)).toBe(true);
  });

  it("keeps Claude's wording recognizable when it does not name sign-in", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      error: "authentication_failed",
      message: {
        model: "<synthetic>",
        content: [{ type: "text", text: "API Error: 401" }],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(events).toContainEqual({
      type: "session.error",
      message: "Claude Code is not signed in.\n\nAPI Error: 401",
    });
  });
});

describe("claude model switching", () => {
  it("restarts a named account with the new model while resuming the provider conversation", async () => {
    const first = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const userCount = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:opus-5",
      modelSettings: {},
      runtimeMode: "supervised",
      providerAccountId: "account-work",
      text: "what did I ask before?",
      attachments: [],
      onEvent: () => undefined,
    });

    await waitFor(() => spawned.length === 2, "replacement Claude process");
    expect(spawned[1]).toEqual(
      expect.arrayContaining([
        "--model",
        "claude-opus-5",
        "--resume",
        "sess_1",
      ]),
    );
    expect(spawned[1]).not.toContain("--session-id");

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;
  });
});

describe("claude legacy account resume", () => {
  it("resumes a legacy thread when the missing account resolves to default", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "default",
    });
    expect(spawned[0]).toEqual(
      expect.arrayContaining(["--resume", "legacy-session"]),
    );
    expect(spawned[0]).not.toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "legacy-session" });
    await turn;
  });

  it("does not resume a legacy default thread under a named account", async () => {
    bindClaudeSession("s1", "legacy-session", "/repo");
    const { turn } = await startTurn("s1", {
      providerAccountId: "account-work",
    });
    expect(spawned[0]).not.toContain("--resume");
    expect(spawned[0]).toContain("--session-id");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });
});

describe("claude subagents", () => {
  it.each(["allow", "deny"] as const)(
    "routes a child permission decision: %s",
    async (decision) => {
      const { events, turn } = await startTurn("s1");
      emit({
        type: "control_request",
        request_id: "child_permission",
        session_id: "sess_child",
        parent_tool_use_id: "toolu_agent",
        request: {
          subtype: "can_use_tool",
          tool_name: "Read",
          tool_use_id: "child_read",
          input: { file_path: "/home/user/.gitconfig" },
        },
      });
      const approval = events.find(
        (event) => event.type === "approval.requested",
      )!;
      expect(approval).toMatchObject({ callId: "child_read" });
      respondClaudeApproval("s1", approval.requestId, decision);
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id ===
              "child_permission",
          ),
        "child decision",
      );
      expect(
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "child_permission",
        ),
      ).toMatchObject({
        type: "control_response",
        response: { response: { behavior: decision } },
      });
      expect(
        events.filter((event) => event.type === "session.providerBound").at(-1),
      ).toMatchObject({ providerSessionId: "sess_1" });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("keeps simultaneous child questions reachable in the single-question UI", async () => {
    const { events, turn } = await startTurn("s1");
    for (const id of ["child_a", "child_b"]) {
      emit({
        type: "control_request",
        request_id: id,
        parent_tool_use_id: `agent_${id}`,
        request: {
          subtype: "can_use_tool",
          tool_name: "AskUserQuestion",
          input: {
            questions: [
              {
                question: `Question from ${id}`,
                options: [{ label: "Proceed" }],
              },
            ],
          },
        },
      });
    }
    expect(
      events.filter((event) => event.type === "question.asked"),
    ).toHaveLength(1);
    for (const id of ["child_a", "child_b"]) {
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      const request = session.pendingQuestion!;
      expect(request.questions[0].prompt).toBe(`Question from ${id}`);
      respondClaudeQuestion(
        "s1",
        request.requestId,
        id === "child_a"
          ? {
              kind: "answered",
              answers: {
                [request.questions[0].id]: [request.questions[0].options[0].id],
              },
            }
          : { kind: "skipped" },
      );
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id === id,
          ),
        "question response",
      );
      expect(
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id === id,
        ),
      ).toMatchObject({
        response: {
          response: { behavior: id === "child_a" ? "allow" : "deny" },
        },
      });
    }
    expect(
      events.reduce(applyHarnessEvent, newSession("claude", "/repo"))
        .pendingQuestion,
    ).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it.each(["child_a", "child_b"])(
    "preserves the remaining question when %s is cancelled by the server",
    async (cancelled) => {
      const { events, turn } = await startTurn("s1");
      for (const id of ["child_a", "child_b"]) {
        emit({
          type: "control_request",
          request_id: id,
          parent_tool_use_id: `agent_${id}`,
          request: {
            subtype: "can_use_tool",
            tool_name: "AskUserQuestion",
            input: {
              questions: [{ question: id, options: [{ label: "Proceed" }] }],
            },
          },
        });
      }
      emit({ type: "control_cancel_request", request_id: cancelled });
      await waitFor(
        () => events.some((event) => event.type === "question.resolved"),
        "cancelled question",
      );
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      const remaining = cancelled === "child_a" ? "child_b" : "child_a";
      expect(session.pendingQuestion?.questions[0].prompt).toBe(remaining);
      respondClaudeQuestion("s1", session.pendingQuestion!.requestId, {
        kind: "skipped",
      });
      await waitFor(
        () =>
          parse().some(
            (message) =>
              (message.response as Record<string, unknown>)?.request_id ===
              remaining,
          ),
        "remaining question response",
      );
      expect(
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            cancelled,
        ),
      ).toBe(false);
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("fails the active turn if a child permission reply cannot be delivered", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "control_request",
      request_id: "child_permission",
      parent_tool_use_id: "toolu_agent",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/home/user/.gitconfig" },
      },
    });
    const approval = events.find(
      (event) => event.type === "approval.requested",
    )!;
    let outcome: unknown;
    void turn.catch((error) => {
      outcome = error;
    });
    writeChild.mockRejectedValueOnce(new Error("Broken pipe"));
    respondClaudeApproval("s1", approval.requestId, "allow");
    await waitFor(() => outcome instanceof Error, "failed permission delivery");
    expect(outcome).toMatchObject({ message: "Broken pipe" });
    expect(events).toContainEqual({
      type: "session.error",
      message: "Broken pipe",
    });
  });

  it.each([
    {
      scenario: "different descriptions",
      descriptions: ["Explore the auth module", "Review the tests"],
    },
    {
      scenario: "identical descriptions",
      descriptions: ["Explore the auth module", "Explore the auth module"],
    },
  ])(
    "shows one row per background subagent when the task list comes first ($scenario)",
    async ({ descriptions }) => {
      const { events, turn } = await startTurn("s1");
      const agents = [
        { id: "toolu_a", task: "t1", description: descriptions[0] },
        { id: "toolu_b", task: "t2", description: descriptions[1] },
      ];

      emit({
        type: "assistant",
        session_id: "sess_1",
        message: {
          content: agents.map((agent) => ({
            type: "tool_use",
            id: agent.id,
            name: "Agent",
            input: {
              description: agent.description,
              subagent_type: "explore",
              run_in_background: true,
            },
          })),
        },
      });
      // Claude lists the tasks, with no tool_use_id, before it announces them.
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: agents.map((agent) => ({
          task_id: agent.task,
          task_type: "local_agent",
          description: agent.description,
        })),
      });
      // Each listed task must claim a different call, even before task_started
      // supplies the authoritative IDs for agents with identical descriptions.
      expect(
        new Set(
          events.flatMap((event) =>
            event.type === "tool.updated" ? [event.callId] : [],
          ),
        ),
      ).toEqual(new Set(["toolu_a", "toolu_b"]));
      for (const agent of agents) {
        emit({
          type: "system",
          subtype: "task_started",
          task_id: agent.task,
          tool_use_id: agent.id,
          description: agent.description,
          task_type: "local_agent",
          is_backgrounded: true,
        });
      }

      await waitFor(
        () =>
          events.filter(
            (event) =>
              event.type === "tool.updated" && event.callId === "toolu_b",
          ).length > 0,
        "second task started",
      );
      const rows = events.flatMap((event) =>
        event.type === "tool.started" && event.kind === "agent"
          ? [event.callId]
          : [],
      );
      expect(rows).toEqual(["toolu_a", "toolu_b"]);

      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t1",
        tool_use_id: "toolu_a",
        status: "completed",
        summary: "First agent finished",
      });
      const session = events.reduce(
        applyHarnessEvent,
        newSession("claude", "/repo"),
      );
      expect(
        session.blocks.find((block) => block.tool?.callId === "toolu_a")?.tool,
      ).toMatchObject({ status: "completed", detail: "First agent finished" });
      expect(
        session.blocks.find((block) => block.tool?.callId === "toolu_b")?.tool,
      ).toMatchObject({ status: "in_progress" });
      emit({
        type: "system",
        subtype: "task_notification",
        task_id: "t2",
        tool_use_id: "toolu_b",
        status: "completed",
        summary: "Second agent finished",
      });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
    },
  );

  it("keeps an unmatched background subagent visible until it finishes", async () => {
    const { events, turn } = await startTurn("s1");
    const description = "Explore the auth module";
    const task = {
      task_id: "t1",
      task_type: "local_agent",
      description,
    };
    // A task can be listed without an Agent call in the parent transcript.
    for (let i = 0; i < 2; i++) {
      emit({
        type: "system",
        subtype: "background_tasks_changed",
        tasks: [task],
      });
    }
    emit({
      type: "system",
      subtype: "task_progress",
      task_id: "t1",
      description,
      summary: "Reading the auth module",
    });
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      session.blocks.filter((block) => block.tool?.kind === "agent"),
    ).toHaveLength(1);
    expect(
      session.blocks.find(
        (block) => block.tool?.callId === `agent:${description}`,
      )?.tool,
    ).toMatchObject({
      status: "in_progress",
      detail: "Reading the auth module",
    });

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      status: "completed",
      summary: "Found the auth entry points",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const finished = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      finished.blocks.filter((block) => block.tool?.kind === "agent"),
    ).toHaveLength(1);
    expect(
      finished.blocks.find(
        (block) => block.tool?.callId === `agent:${description}`,
      )?.tool,
    ).toMatchObject({
      status: "completed",
      detail: "Found the auth entry points",
    });
  });

  it("stays busy after a parent result while a background subagent is running", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Explore the auth module",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      description: "Explore the auth module",
      task_type: "local_agent",
      is_backgrounded: true,
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_agent",
            content: "Backgrounded",
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(
      events.some(
        (event) =>
          event.type === "tool.started" &&
          event.kind === "agent" &&
          event.title === "Explore the auth module",
      ),
    ).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "t1",
      tool_use_id: "toolu_agent",
      status: "completed",
      summary: "Found the tokens",
    });
    // The notification wakes Claude for a follow-up turn; that turn's result
    // is what ends the MonoCode turn.
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    emitFollowUpTurn("The explorer found the tokens.");
    await turn;
    expect(settled).toBe(true);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      true,
    );
  });

  it("ignores the empty result a resume emits for a replayed background task", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    // After a resume, the CLI re-reports a background task the session had
    // started and answers it with an empty zero-turn result before the real
    // turn runs.
    emit({
      type: "system",
      subtype: "task_notification",
      task_id: "bash_1",
      status: "stopped",
      summary:
        "Background shell command didn't finish before the previous session ended",
      session_id: "sess_1",
    });
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emitFollowUpTurn("hello");
    await turn;
    expect(settled).toBe(true);
  });

  it("drops a usage limit reported for a replayed background task", async () => {
    const { events, turn } = await startTurn("s1");

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "rate_limit_event",
      session_id: "sess_1",
      rate_limit_info: { status: "rejected", resetsAt: 1 },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_1",
      num_turns: 0,
      result: "",
      origin: { kind: "task-notification" },
    });
    emit({
      type: "result",
      subtype: "error_during_execution",
      session_id: "sess_1",
      is_error: true,
      num_turns: 1,
      result: "Something else went wrong",
    });

    await turn.catch(() => {});
    expect(events.some((event) => event.type === "usage.limited")).toBe(false);
  });

  it("does not end the turn on a subagent result", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "result",
      subtype: "success",
      session_id: "sess_sub",
      parent_tool_use_id: "toolu_agent",
    });

    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(settled).toBe(true);
  });

  it("does not dump subagent assistant text into the parent transcript", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Explore", subagent_type: "explore" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: { content: [{ type: "text", text: "I will grep for tokens" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(
      events.some(
        (event) =>
          event.type === "message.delta" &&
          event.text.includes("I will grep for tokens"),
      ),
    ).toBe(false);
  });

  it("mirrors a subagent's tools, thinking and prose onto its own row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: {
              description: "Correctness review",
              subagent_type: "explore",
            },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        id: "msg_sub_1",
        model: "claude-haiku-4-5",
        content: [
          { type: "thinking", thinking: "Start with the reducer." },
          { type: "text", text: "I will grep for tokens" },
          {
            type: "tool_use",
            id: "toolu_sub_read",
            name: "Read",
            input: { file_path: "/repo/src/App.tsx" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    expect(
      events
        .reduce(applyHarnessEvent, newSession("claude", "/repo"))
        .blocks.find((block) => block.tool?.callId === "toolu_agent")?.agentRun
        ?.model,
    ).toBe("claude-haiku-4-5");
    const steps = events.filter((event) => event.type === "agent.step");
    expect(steps.every((step) => step.callId === "toolu_agent")).toBe(true);
    expect(
      steps.map((step) => [step.stepId, step.kind, step.text, step.status]),
    ).toEqual([
      ["msg_sub_1:thinking", "reasoning", "Start with the reducer.", undefined],
      ["msg_sub_1:text", "message", "I will grep for tokens", undefined],
      ["toolu_sub_read", "tool", "Read /repo/src/App.tsx", "in_progress"],
      ["toolu_sub_read", "tool", "", "completed"],
    ]);
  });

  it("keeps a failed subagent tool result on its tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Run tests" },
          },
        ],
      },
    });
    emit({
      type: "assistant",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_sub_bash",
            name: "Bash",
            input: { command: "npm test" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_bash",
            is_error: true,
            content: [{ type: "text", text: "Tests failed: assertion error" }],
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    expect(
      session.blocks.find((block) => block.tool?.callId === "toolu_agent")
        ?.agentRun?.steps,
    ).toMatchObject([
      {
        id: "toolu_sub_bash",
        kind: "tool",
        text: "npm test",
        toolKind: "execute",
        status: "failed",
        detail: "Tests failed: assertion error",
      },
    ]);
  });

  it("does not mirror a subagent result onto the parent tool row", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_agent",
            name: "Agent",
            input: { description: "Correctness review" },
          },
        ],
      },
    });
    emit({
      type: "user",
      parent_tool_use_id: "toolu_agent",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_sub_read",
            content: "export function App() {}",
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;

    // The parent stays in flight: only the subagent's own row settles.
    expect(
      events.some(
        (event) =>
          event.type === "tool.updated" &&
          event.callId === "toolu_agent" &&
          event.status === "completed",
      ),
    ).toBe(false);
  });

  it("ends the turn once a subagent has reported back inline", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    await turn;
    expect(settled).toBe(true);
  });

  it("routes an unexpected provider exit to the turn that is actually running", async () => {
    const first = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await first.turn;

    const secondEvents: HarnessEvent[] = [];
    const userMessages = parse().filter(
      (message) => message.type === "user",
    ).length;
    const second = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      text: "try again",
      attachments: [],
      onEvent: (event) => secondEvents.push(event),
    });
    await waitFor(
      () =>
        parse().filter((message) => message.type === "user").length >
        userMessages,
      "second user prompt",
    );

    onExit?.(1);
    await expect(second).rejects.toThrow("Claude Code exited");
    expect(first.events.some((event) => event.type === "session.ended")).toBe(
      false,
    );
    expect(secondEvents).toContainEqual({ type: "session.ended", code: 1 });
    expect(secondEvents).toContainEqual({
      type: "session.error",
      message: "Claude Code exited",
    });
  });
});

describe("claude background tasks", () => {
  it("sends the full script and output path on the background row", async () => {
    const { events } = await startTurn("s1");
    const command = "sleep 30\nprintf 'done\\n'";
    const outputPath = "/private/tmp/claude-501/my project/session/tasks/b1.output";
    emitBackgroundBash("b1", { command, outputPath });

    expect(events.find((event) =>
      event.type === "tool.started" && event.callId === "background:b1",
    )).toMatchObject({ command, outputPath, title: "sleep 30" });
  });

  it("leaves the output path unset when the tool result has none", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash();
    const row = events.find((event) =>
      event.type === "tool.started" && event.callId === "background:b1",
    );
    expect(row).toHaveProperty("command", "sleep 30 && echo done");
    expect(row).not.toHaveProperty("outputPath");
  });

  it("leaves command metadata unset for a task without a source tool", async () => {
    const { events } = await startTurn("s1");
    emit({
      type: "system",
      subtype: "task_started",
      task_id: "orphan",
      description: "A resumed command",
      task_type: "local_bash",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    const row = events.find((event) =>
      event.type === "tool.started" && event.callId === "background:orphan",
    );
    expect(row).toMatchObject({ title: "A resumed command", background: true });
    expect(row).not.toHaveProperty("command");
    expect(row).not.toHaveProperty("outputPath");
  });

  it("leaves the command unset when the source has no shell script", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash("b1", { input: { description: "wait" } });
    const row = events.find((event) =>
      event.type === "tool.started" && event.callId === "background:b1",
    );
    expect(row).toMatchObject({ background: true });
    expect(row).not.toHaveProperty("command");
  });

  it("clears remembered paths before the next user turn", async () => {
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash("b1", { outputPath: "/tmp/claude-501/tasks/b1.output" });
    emitBashFinished();
    emitFollowUpTurn("Done.");
    await turn;

    const nextTurn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "again",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(() => parse().filter((m) => m.type === "user").length === 2, "next prompt");
    emitBackgroundBash("b2");
    const row = events.find((event) =>
      event.type === "tool.started" && event.callId === "background:b2",
    );
    expect(row).toHaveProperty("command", "sleep 30 && echo done");
    expect(row).not.toHaveProperty("outputPath");
    await cancelClaudeTurn("s1");
    await nextTurn;
  });

  it("keeps the turn working through a background command and Claude's follow-up", async () => {
    const { events, turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);
    expect(events.some((event) => event.type === "message.completed")).toBe(
      false,
    );
    expect(backgroundUpdates(events)).toEqual([
      ["Wait 30 seconds then print done"],
    ]);

    emitBashFinished();
    await new Promise((r) => setTimeout(r, 30));
    expect(settled).toBe(false);

    emitFollowUpTurn("It finished and printed done.");
    await turn;
    expect(backgroundUpdates(events)).toEqual([
      ["Wait 30 seconds then print done"],
      [],
    ]);
    // The command waited on sits under the message Claude left off with as
    // a row of its own, and the reply is a new message after it, once.
    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const turn1 = session.blocks.slice(1);
    const background = turn1.find((block) => block.tool?.background);
    expect(background?.tool).toMatchObject({
      callId: "background:b1",
      status: "completed",
      detail:
        'Background command "sleep 30 && echo done" completed (exit code 0)',
    });
    expect(background?.text).toContain("sleep 30");
    expect(
      turn1
        .filter((block) => block.role === "assistant" || block.tool?.background)
        .map((block) => (block.tool?.background ? "[background]" : block.text)),
    ).toEqual(["waiting", "[background]", "It finished and printed done."]);
    const items = groupTurnItems(turn1, { settled: true });
    const fold = foldableWork(items);
    const answer = items.at(-1);
    expect(answer?.type === "block" && answer.block.text).toBe(
      "It finished and printed done.",
    );
    // What Claude yielded with is its answer; the follow-up does not fold it.
    expect(
      (fold ? foldedBlocks(items, fold) : []).map((block) => block.text),
    ).not.toContain("waiting");
  });

  it("shows the waited-on command as a live row under Claude's last message", async () => {
    const { events } = await startTurn("s1");
    emitBackgroundBash();
    await new Promise((r) => setTimeout(r, 10));

    const session = events.reduce(
      applyHarnessEvent,
      newSession("claude", "/repo"),
    );
    const last = session.blocks.at(-1);
    expect(session.blocks.at(-2)?.text).toBe("waiting");
    expect(last?.tool).toMatchObject({
      background: true,
      status: "in_progress",
      kind: "execute",
    });
    const items = groupTurnItems(session.blocks.slice(1));
    const group = items.at(-1);
    expect(group?.type === "activity" && workSummaryLine(group.blocks, true)).toBe(
      "Running in background",
    );
  });

  it("lets the turn go if a finished task never wakes Claude", async () => {
    const { turn } = await startTurn("s1");
    let settled = false;
    void turn.then(() => {
      settled = true;
    });
    emitBackgroundBash();

    vi.useFakeTimers();
    try {
      emitBashFinished();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(settled).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops background commands when the turn is stopped", async () => {
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash("b7");

    await cancelClaudeTurn("s1");
    await turn;
    const requests = parse().flatMap((m) => {
      const request = m.request as Record<string, unknown> | undefined;
      return request ? [request] : [];
    });
    expect(requests).toContainEqual({ subtype: "stop_task", task_id: "b7" });
    expect(requests.at(-1)).toEqual({ subtype: "interrupt" });
    expect(events.some((event) => event.type === "message.completed")).toBe(
      true,
    );
  });
});

describe("claude plan permissions", () => {
  it("answers residual plan-mode permissions without prompting the user", async () => {
    const { events, turn } = await startTurn("s1", {
      runtimeMode: "auto",
      intent: "plan",
    });

    emit({
      type: "control_request",
      request_id: "read_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Read",
        input: { file_path: "/repo/src/App.tsx" },
      },
    });
    emit({
      type: "control_request",
      request_id: "write_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Write",
        input: { file_path: "/repo/src/new.ts" },
      },
    });

    await waitFor(
      () =>
        parse().filter((message) => message.type === "control_response")
          .length >= 2,
      "plan permission responses",
    );
    const responses = parse().filter(
      (message) => message.type === "control_response",
    );
    const read = responses.find(
      (message) =>
        (message.response as Record<string, unknown>)?.request_id === "read_1",
    );
    const write = responses.find(
      (message) =>
        (message.response as Record<string, unknown>)?.request_id === "write_1",
    );
    expect(
      (
        (read?.response as Record<string, unknown>)?.response as Record<
          string,
          unknown
        >
      )?.behavior,
    ).toBe("allow");
    expect(
      (
        (write?.response as Record<string, unknown>)?.response as Record<
          string,
          unknown
        >
      )?.behavior,
    ).toBe("deny");
    expect(events.some((event) => event.type === "approval.requested")).toBe(
      false,
    );

    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("leaves the captured plan ready to build after a subagent explored for it", async () => {
    const { events, turn } = await startTurn("s1", { intent: "plan" });
    let settled = false;
    void turn.then(() => {
      settled = true;
    });

    emitInlineSubagent();
    emit({
      type: "control_request",
      request_id: "exit_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "ExitPlanMode",
        tool_use_id: "toolu_exit",
        input: { plan: "# Plan\n\nRewrite the auth module." },
      },
    });
    await waitFor(
      () =>
        parse().some(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id ===
            "exit_1",
        ),
      "exit plan mode response",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });

    // The turn must end for the session to stop being busy; until it does, the
    // plan's Build control stays disabled however the plan block itself reads.
    await turn;
    expect(settled).toBe(true);

    let session = newSession("claude", "/repo");
    for (const event of events) session = applyHarnessEvent(session, event);
    const plan = session.blocks.find((block) => block.role === "plan");
    expect(plan?.text).toContain("Rewrite the auth module.");
    expect(plan?.streaming).toBeFalsy();
    expect(plan?.plan?.status).toBe("ready");
  });
});

describe("claude manual compaction", () => {
  it("runs the built-in command and requires a compact boundary", async () => {
    const { turn } = await startTurn("s1");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    sent.length = 0;

    const events: HarnessEvent[] = [];
    const compact = compactClaudeContext({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      runtimeMode: "supervised",
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () => parse().some((message) => message.type === "user"),
      "compact command",
    );
    expect(parse().find((message) => message.type === "user")).toMatchObject({
      message: { content: [{ type: "text", text: "/compact" }] },
    });

    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { content: [{ type: "text", text: "not transcript output" }] },
    });
    emit({
      type: "system",
      subtype: "compact_boundary",
      session_id: "sess_1",
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await compact;

    expect(events).toContainEqual({
      type: "status",
      text: "Compacted context",
    });
    expect(events.some((event) => event.type === "message.delta")).toBe(false);
  });
});

describe("claude Remote Control at startup (fork)", () => {
  beforeEach(() => {
    __resetRemoteControlStore();
  });

  async function startWithInitReply(reply: Record<string, unknown>) {
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "hello",
      attachments: [],
      onEvent: () => undefined,
    });
    await waitFor(
      () =>
        parse().some((m) => {
          const request = m.request as Record<string, unknown> | undefined;
          return request?.subtype === "initialize";
        }),
      "initialize",
    );
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: "monocode_1", response: reply },
    });
    await waitFor(() => parse().some((m) => m.type === "user"), "user prompt");
    // Wrapped: an async function returning the turn would wait for it to end.
    return { turn };
  }

  function remoteControlRequests() {
    return parse().filter((m) => {
      const request = m.request as Record<string, unknown> | undefined;
      return request?.subtype === "remote_control";
    });
  }

  it("turns Remote Control on once when Claude's setting asks", async () => {
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: true,
      remote_control_available: true,
    });
    await waitFor(() => remoteControlRequests().length > 0, "remote_control");
    expect(remoteControlRequests()).toEqual([
      expect.objectContaining({
        type: "control_request",
        request: { subtype: "remote_control", enabled: true },
      }),
    ]);

    // Its own reply must not ask again.
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "monocode_2",
        response: { bridge_session_id: "b1" },
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(remoteControlRequests()).toHaveLength(1);
  });

  it("starts it when the user turned it on, and keeps the phone link", async () => {
    setRemoteControlWanted("s1", true);
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: false,
      remote_control_available: true,
    });
    await waitFor(() => remoteControlRequests().length > 0, "remote_control");
    expect(remoteControlState("s1")).toEqual({ status: "starting" });
    const onId = remoteControlRequests()[0]?.request_id;
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: onId,
        response: { session_url: "https://claude.ai/code/session_1" },
      },
    });
    await waitFor(() => remoteControlState("s1").status === "on", "on");
    expect(remoteControlState("s1")).toEqual({
      status: "on",
      url: "https://claude.ai/code/session_1",
    });

    // Off again while the session runs, as the composer button does it.
    setRemoteControlWanted("s1", false);
    expect(setClaudeRemoteControl("s1", false)).toBe(true);
    await waitFor(() => remoteControlRequests().length > 1, "remote_control off");
    const off = remoteControlRequests().at(-1);
    expect(off?.request).toEqual({ subtype: "remote_control", enabled: false });
    emit({
      type: "control_response",
      response: { subtype: "success", request_id: off?.request_id, response: {} },
    });
    await waitFor(() => remoteControlState("s1").status === "off", "off");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("stays on, and says why, when turning it off fails", async () => {
    setRemoteControlWanted("s1", true);
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: false,
      remote_control_available: true,
    });
    await waitFor(() => remoteControlRequests().length > 0, "remote_control");
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: remoteControlRequests()[0]?.request_id,
        response: { session_url: "https://claude.ai/code/session_1" },
      },
    });
    await waitFor(() => remoteControlState("s1").status === "on", "on");
    // A cancelled turn mutes updates; the switch and its answer still count.
    await cancelClaudeTurn("s1");
    setRemoteControlWanted("s1", false);
    expect(setClaudeRemoteControl("s1", false)).toBe(true);
    await waitFor(() => remoteControlRequests().length > 1, "remote_control off");
    expect(remoteControlActive("s1")).toBe(true);
    emit({
      type: "control_response",
      response: {
        subtype: "error",
        request_id: remoteControlRequests().at(-1)?.request_id,
        error: "bridge busy",
      },
    });
    await waitFor(() => remoteControlState("s1").status === "on" &&
      "error" in remoteControlState("s1"), "still on");
    expect(remoteControlState("s1")).toEqual({
      status: "on",
      url: "https://claude.ai/code/session_1",
      error: "bridge busy",
    });
    await turn.catch(() => undefined);
  });

  it("lets a turn from the phone through after one cancelled here", async () => {
    setRemoteControlWanted("s1", true);
    const events: HarnessEvent[] = [];
    const turn = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "hello",
      attachments: [],
      onEvent: (event) => events.push(event),
    });
    await waitFor(
      () =>
        parse().some(
          (m) => (m.request as Record<string, unknown> | undefined)?.subtype === "initialize",
        ),
      "initialize",
    );
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: "monocode_1",
        response: { remote_control_available: true },
      },
    });
    await waitFor(() => remoteControlRequests().length > 0, "remote_control");
    emit({
      type: "control_response",
      response: {
        subtype: "success",
        request_id: remoteControlRequests()[0]?.request_id,
        response: {},
      },
    });
    await waitFor(() => remoteControlState("s1").status === "on", "on");
    await cancelClaudeTurn("s1");
    await turn.catch(() => undefined);
    events.length = 0;

    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { id: "m_phone", role: "assistant", content: [{ type: "text", text: "from phone" }] },
    });
    await waitFor(
      () => events.some((e) => e.type === "message.delta" && e.text.includes("from phone")),
      "phone reply",
    );
    // While a message sent here is still being prepared, nothing is lost.
    const preparing: HarnessEvent[] = [];
    takeOverRemoteTurn("s1", (event) => preparing.push(event));
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { id: "m_phone_gap", role: "assistant", content: [{ type: "text", text: "said meanwhile" }] },
    });
    await waitFor(
      () =>
        preparing.some(
          (e) =>
            e.type === "earlier.turn" &&
            e.event.type === "message.delta" &&
            e.event.text.includes("said meanwhile"),
        ),
      "reply while preparing",
    );
    // A message sent here meanwhile waits for the phone's turn to end.
    const own: HarnessEvent[] = [];
    const next = sendClaudeTurn({
      sessionId: "s1",
      cwd: "/repo",
      model: "claude:claude-sonnet-5",
      modelSettings: {},
      runtimeMode: "supervised",
      text: "again",
      attachments: [],
      onEvent: (event) => own.push(event),
    });
    let settled = false;
    void next.then(() => {
      settled = true;
    });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(parse().filter((m) => m.type === "user")).toHaveLength(1);
    // The app no longer hears the last message's events, so the rest of the
    // phone's reply comes through the waiting one's, marked as earlier.
    events.length = 0;
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { id: "m_phone2", role: "assistant", content: [{ type: "text", text: "rest of it" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await waitFor(
      () =>
        own.some(
          (e) => e.type === "earlier.turn" && e.event.type === "message.completed",
        ),
      "phone reply completed",
    );
    expect(events).toEqual([]);
    expect(
      own.some(
        (e) =>
          e.type === "earlier.turn" &&
          e.event.type === "message.delta" &&
          e.event.text.includes("rest of it"),
      ),
    ).toBe(true);

    // Then it runs to its own result, not the phone's.
    await waitFor(
      () => parse().filter((m) => m.type === "user").length > 1,
      "second prompt",
    );
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(settled).toBe(false);
    own.length = 0;
    emit({ type: "system", subtype: "init", session_id: "sess_1" });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: { id: "m_own", role: "assistant", content: [{ type: "text", text: "my answer" }] },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await next;
    expect(own.some((e) => e.type === "earlier.turn")).toBe(false);
    expect(own.some((e) => e.type === "message.delta" && e.text.includes("my answer"))).toBe(true);
  });

  it("says so when the account can't use Remote Control", async () => {
    setRemoteControlWanted("s1", true);
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: false,
      remote_control_available: false,
    });
    await waitFor(() => remoteControlState("s1").status === "failed", "failed");
    expect(remoteControlRequests()).toHaveLength(0);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("can't switch a session whose Claude isn't running", () => {
    expect(setClaudeRemoteControl("nobody", true)).toBe(false);
  });

  it("keeps it off when the user turned it off, whatever Claude's setting", async () => {
    setRemoteControlWanted("s1", false);
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: true,
      remote_control_available: true,
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(remoteControlRequests()).toHaveLength(0);
  });

  it("leaves Remote Control off when the setting is off", async () => {
    const { turn } = await startWithInitReply({
      remote_control_auto_enable: false,
      remote_control_available: true,
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(remoteControlRequests()).toHaveLength(0);
  });
});

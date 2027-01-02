import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { applyHarnessEvent } from "../../core/apply";
import { newSession } from "../../../../features/sessions/model/session";
import {
  foldableWork,
  foldedBlocks,
  groupTurnItems,
  workSummaryLine,
} from "../../../../features/sessions/model/transcriptActivity";

const sent: string[] = [];
const spawned: string[][] = [];
let onLine: ((line: string) => void) | undefined;
let onExit: ((code?: number | null) => void) | undefined;
const writeChild = vi.fn(async (_id: string, line: string) => {
  sent.push(line);
  const frame = JSON.parse(line);
  if (frame.type === "control_request") {
    onLine?.(JSON.stringify({ type: "control_response", response: {
      subtype: "success", request_id: frame.request_id, response: {},
    } }));
  }
});

vi.mock("../../core/child", () => ({
  resolveClaudeBinary: async () => ({ path: "/fake/claude" }),
  spawnChild: async (_id: string, _path: string, args: string[]) => {
    spawned.push(args);
  },
  killChild: async () => undefined,
  transferProviderSession: async () => undefined,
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

const { readFileBase64, saveGeneratedImage, deleteGeneratedImages } = vi.hoisted(
  () => ({
    readFileBase64: vi.fn(async (_path: string) => "aGk="),
    saveGeneratedImage: vi.fn(
      async (input: { data: string; name: string }) => ({
        path: `/store/${input.name}`,
        mimeType: "image/png",
        size: 2,
      }),
    ),
    deleteGeneratedImages: vi.fn(async (_paths: string[]) => undefined),
  }),
);
vi.mock("../../../../platform/tauri/fs", async (original) => ({
  ...(await original<typeof import("../../../../platform/tauri/fs")>()),
  readFileBase64,
  saveGeneratedImage,
  deleteGeneratedImages,
}));

const {
  bindClaudeSession,
  cancelClaudeTurn,
  compactClaudeContext,
  respondClaudeApproval,
  respondClaudeQuestion,
  restoreClaudeTaskLists,
  sendClaudeTurn,
  stopClaudeSession,
  __claudeTestReset,
  watchClaudeSession,
  hasClaudeLiveWork,
} = await import("./claude");
import type { HarnessEvent } from "../../core/types";
import { setDangerGuard } from "../../core/dangerGuard";
import type { RuntimeMode, TurnIntent } from "../../../../features/sessions/model/session";

function parse() {
  return sent.map((line) => JSON.parse(line) as Record<string, unknown>);
}

function emit(rec: Record<string, unknown>) {
  onLine!(JSON.stringify(rec));
}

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
    habitAppCli?: string;
    runtimeMode?: RuntimeMode;
    intent?: TurnIntent;
    providerAccountId?: string;
  } = {},
) {
  const events: HarnessEvent[] = [];
  const turn = sendClaudeTurn({
    sessionId,
    cwd: "/repo",
    model: "claude:claude-sonnet-5",
    modelSettings: {},
    runtimeMode: options.runtimeMode ?? "supervised",
    habitAppCli: options.habitAppCli,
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

function emitBackgroundBash(taskId = "b1") {
  emit({
    type: "assistant",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_use",
          id: "toolu_bash",
          name: "Bash",
          input: { command: "sleep 30 && echo done", run_in_background: true },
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
    is_backgrounded: true,
  });
  emit({
    type: "user",
    session_id: "sess_1",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "toolu_bash",
          content: `Command running in background with ID: ${taskId}`,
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

describe("claude shell script", () => {
  it("keeps the whole shell script on the call and its completion", async () => {
    const { events, turn } = await startTurn("s1");
    const script = "git push\ngh pr view 5";
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_script",
            name: "Bash",
            input: { command: script },
          },
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: "toolu_script", content: "ok" },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.started",
        callId: "toolu_script",
        title: "git push",
        command: script,
      }),
    );
    expect(events).toContainEqual(
      expect.objectContaining({
        type: "tool.updated",
        callId: "toolu_script",
        status: "completed",
        command: script,
      }),
    );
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

    await stopClaudeSession("s1");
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
      () => parse().filter((message) => message.type === "user").length > userCount,
      "follow-up prompt",
    );
    if (spawned.length > spawnCount) {
      emit({ type: "system", subtype: "init", session_id: options.providerSessionId ?? "sess_1" });
    }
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

  it("keeps earlier tasks across a live plan to build permission change", async () => {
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
    expect(spawned).toHaveLength(1);
    expect(parse()).toContainEqual(expect.objectContaining({ request: { subtype: "set_permission_mode", mode: "default" } }));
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

  it("keeps the task map when an idle account switch resumes the conversation", async () => {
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
    expect(spawned.at(-1)).toContain("--resume");
    emitTaskTool(
      "toolu_u1",
      "TaskUpdate",
      { taskId: "1", status: "completed" },
      "Updated task #1 status",
    );
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await second;

    expect(events.some((event) => event.type === "tasks.updated")).toBe(true);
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

describe("claude model switching", () => {
  it("changes a named account model through control in the same process", async () => {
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

    await waitFor(() => parse().some((frame) => (frame.request as Record<string, unknown>)?.subtype === "set_model"), "set_model");
    expect(spawned).toHaveLength(1);
    expect(parse()).toContainEqual(expect.objectContaining({ request: { subtype: "set_model", model: "claude-opus-5" } }));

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

  it("ends at the parent result while a background subagent keeps running", async () => {
    const { events, turn } = await startTurn("s1");
    emit({ type: "system", subtype: "task_started", task_id: "t1", tool_use_id: "toolu_agent",
      description: "Explore auth", task_type: "local_agent", is_backgrounded: true });
    emit({ type: "result", subtype: "success" });
    await turn;
    expect(hasClaudeLiveWork("s1")).toBe(true);
    expect(events).toContainEqual({ type: "message.completed" });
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
    await expect(second).rejects.toThrow("Claude stopped unexpectedly (exit code 1).");
    expect(first.events.some((event) => event.type === "session.ended")).toBe(
      false,
    );
    expect(secondEvents).toContainEqual({ type: "session.ended", code: 1 });
    expect(secondEvents).toContainEqual({
      type: "session.error",
      message: "Claude stopped unexpectedly (exit code 1).",
    });
  });
});

describe("claude background tasks", () => {
  it("ends the sent turn at result and reports the job wake as a separate provider turn", async () => {
    const providerEvents: HarnessEvent[] = [];
    const watcher = {
      jobs: vi.fn(), turnStarted: vi.fn(() => (event: HarnessEvent) => providerEvents.push(event)), turnEnded: vi.fn(),
    };
    watchClaudeSession("s1", watcher);
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash(); await turn;
    expect(watcher.jobs).toHaveBeenLastCalledWith([expect.objectContaining({ id: "b1", kind: "shell" })]);
    expect(hasClaudeLiveWork("s1")).toBe(true);
    emitBashFinished(); emitFollowUpTurn("It finished and printed done.");
    expect(watcher.turnStarted).toHaveBeenCalledExactlyOnceWith("job");
    expect(watcher.turnEnded).toHaveBeenCalledExactlyOnceWith({ status: "completed" });
    expect(providerEvents).toContainEqual({ type: "message.delta", text: "It finished and printed done." });
    expect(events.some((event) => event.type === "background.updated")).toBe(false);
  });

  it("completes the Bash tool row when its background tool_result arrives", async () => {
    const { events, turn } = await startTurn("s1");
    emitBackgroundBash(); await turn;
    expect(events).toContainEqual(expect.objectContaining({
      type: "tool.updated", callId: "toolu_bash", status: "completed",
      detail: "Command running in background with ID: b1",
    }));
    expect(events.some((event) => event.type === "tool.started" && event.background)).toBe(false);
  });

  it("needs no grace timer when a finished task never wakes Claude", async () => {
    const { turn } = await startTurn("s1");
    emitBackgroundBash(); await turn;
    emitBashFinished();
    expect(hasClaudeLiveWork("s1")).toBe(false);
  });

  it("keeps background commands alive when Stop interrupts a later turn", async () => {
    const { turn } = await startTurn("s1");
    emitBackgroundBash("b7"); await turn;
    await cancelClaudeTurn("s1");
    const requests = parse().flatMap((m) => m.request ? [m.request] : []);
    expect(requests).not.toContainEqual({ subtype: "stop_task", task_id: "b7" });
    expect(requests.at(-1)).toEqual({ subtype: "interrupt" });
    expect(hasClaudeLiveWork("s1")).toBe(true);
  });
});

describe("claude guarded full access", () => {
  afterEach(() => setDangerGuard(() => false));

  it("runs ordinary tools and asks before a command that cannot be undone", async () => {
    setDangerGuard((sessionId) => sessionId === "s1");
    const { events, turn } = await startTurn("s1", { runtimeMode: "full-access" });
    // Not bypass: every tool call comes back to the client, which decides.
    expect(spawned[0]).toContain("default");
    expect(spawned[0]).not.toContain("bypassPermissions");
    const ask = (id: string, tool: string, input: Record<string, unknown>) =>
      emit({
        type: "control_request",
        request_id: id,
        request: { subtype: "can_use_tool", tool_name: tool, tool_use_id: id, input },
      });
    const answer = (id: string) =>
      parse().find(
        (message) =>
          (message.response as Record<string, unknown>)?.request_id === id,
      );
    ask("write_1", "Write", { file_path: "/elsewhere/new.ts", content: "x" });
    ask("bash_1", "Bash", { command: "npm test && git push origin feature" });
    await waitFor(() => !!answer("write_1") && !!answer("bash_1"), "ordinary tools");
    for (const id of ["write_1", "bash_1"])
      expect(answer(id)).toMatchObject({
        response: { response: { behavior: "allow" } },
      });
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);

    ask("bash_2", "Bash", { command: "git push --force origin main" });
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "approval UI",
    );
    expect(answer("bash_2")).toBeUndefined();
    const approval = events.find((event) => event.type === "approval.requested")!;
    respondClaudeApproval("s1", approval.requestId, "deny");
    await waitFor(() => !!answer("bash_2"), "denial");
    expect(answer("bash_2")).toMatchObject({
      response: { response: { behavior: "deny" } },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("sees every command: ask rules at launch, and any tool that carries one", async () => {
    setDangerGuard((sessionId) => sessionId === "s1");
    const { events, turn } = await startTurn("s1", { runtimeMode: "full-access" });
    // An ask rule beats the user's own allow rules, which would otherwise
    // run a matching command without asking the client.
    const settings = JSON.parse(spawned[0][spawned[0].indexOf("--settings") + 1]);
    expect(settings.permissions).toEqual({ ask: ["Bash", "Monitor"] });
    emit({
      type: "control_request",
      request_id: "monitor_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Monitor",
        tool_use_id: "monitor_1",
        input: { command: "git reset --hard origin/main" },
      },
    });
    await waitFor(
      () => events.some((event) => event.type === "approval.requested"),
      "approval UI",
    );
    const approval = events.find((event) => event.type === "approval.requested")!;
    respondClaudeApproval("s1", approval.requestId, "deny");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("allows a background subagent's ordinary call without a row of its own", async () => {
    setDangerGuard((sessionId) => sessionId === "s1");
    const { events, turn } = await startTurn("s1", { runtimeMode: "full-access" });
    emit({
      type: "control_request",
      request_id: "child_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        tool_use_id: "toolu_child_1",
        input: { command: "npm test" },
      },
    });
    const answer = () =>
      parse().find(
        (message) =>
          (message.response as Record<string, unknown>)?.request_id === "child_1",
      );
    await waitFor(() => !!answer(), "child call");
    expect(answer()).toMatchObject({ response: { response: { behavior: "allow" } } });
    expect(
      events.some(
        (event) => event.type === "tool.updated" && event.callId === "toolu_child_1",
      ),
    ).toBe(false);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("lets a plan turn look around with commands, and nothing more", async () => {
    setDangerGuard((sessionId) => sessionId === "s1");
    const { events, turn } = await startTurn("s1", {
      runtimeMode: "full-access",
      intent: "plan",
    });
    const ask = (id: string, command: string) =>
      emit({
        type: "control_request",
        request_id: id,
        request: { subtype: "can_use_tool", tool_name: "Bash", tool_use_id: id, input: { command } },
      });
    const behavior = (id: string) =>
      (
        parse().find(
          (message) =>
            (message.response as Record<string, unknown>)?.request_id === id,
        )?.response as { response?: { behavior?: string } } | undefined
      )?.response?.behavior;
    // The launch rules send even `ls` to the client, which plan mode would
    // otherwise refuse as a command.
    ask("look_1", "ls -la && git log --oneline -3");
    ask("change_1", "touch notes.txt");
    await waitFor(() => !!behavior("look_1") && !!behavior("change_1"), "plan answers");
    expect(behavior("look_1")).toBe("allow");
    expect(behavior("change_1")).toBe("deny");
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
  });

  it("leaves other full-access sessions on bypass", async () => {
    setDangerGuard((sessionId) => sessionId === "another");
    const { turn } = await startTurn("s1", { runtimeMode: "full-access" });
    expect(spawned[0]).toContain("bypassPermissions");
    const settings = JSON.parse(spawned[0][spawned[0].indexOf("--settings") + 1]);
    expect(settings.permissions).toBeUndefined();
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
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

  it("lets a supervised habit read the app but asks before it writes", async () => {
    const { events, turn } = await startTurn("s1", { habitAppCli: "/app/bin app" });
    const request = (action: string, extra = {}) => emit({
      type: "control_request",
      request_id: action,
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        input: { command: `/app/bin app ${action}`, ...extra },
      },
    });
    request("chats.recent");
    await waitFor(() => parse().some((message) => message.type === "control_response"), "habit read");
    expect(parse()).toContainEqual(expect.objectContaining({
      response: expect.objectContaining({ request_id: "chats.recent", response: expect.objectContaining({ behavior: "allow" }) }),
    }));
    expect(events.some((event) => event.type === "approval.requested")).toBe(false);
    request("sessions.suggest");
    const approval = events.find((event) => event.type === "approval.requested")!;
    respondClaudeApproval("s1", approval.requestId, "deny");
    request("chats.read", { dangerouslyDisableSandbox: true });
    const requests = events.filter((event) => event.type === "approval.requested");
    expect(requests).toHaveLength(2);
    respondClaudeApproval("s1", requests[1].requestId, "deny");
    // The message queued behind the habit asks, even for a read.
    emit({ type: "result", subtype: "success", session_id: "sess_1", queued_turn_count: 1 });
    request("chats.recent --json '{}'");
    const queued = events.filter((event) => event.type === "approval.requested");
    expect(queued).toHaveLength(3);
    respondClaudeApproval("s1", queued[2].requestId, "deny");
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

describe("files the agent sends", () => {
  function sendFiles(input: Record<string, unknown>, id = "toolu_send") {
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [{ type: "tool_use", id, name: "SendUserFile", input }],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          { type: "tool_result", tool_use_id: id, content: "delivered" },
        ],
      },
    });
  }
  const say = (text: string) =>
    emit({
      type: "stream_event",
      session_id: "sess_1",
      event: {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
    });
  const shown = (events: HarnessEvent[]) =>
    events
      .reduce(applyHarnessEvent, newSession("claude", "/repo"))
      .blocks.filter((block) => block.role !== "tool")
      .map((block) =>
        block.role === "image" ? `image:${block.image?.path}` : block.text,
      );

  beforeEach(() => {
    readFileBase64.mockClear();
    saveGeneratedImage.mockClear();
    deleteGeneratedImages.mockClear();
  });

  it("shows a sent picture in the chat, above what the agent says next", async () => {
    let saved: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      (input) =>
        new Promise((resolve) => {
          saved = () =>
            resolve({ path: "/store/copy.png", mimeType: "image/png", size: 2 });
          void input;
        }),
    );
    const { events, turn } = await startTurn("s1");
    sendFiles({
      files: ["shots/classic.png", "/repo/out/report.pdf"],
      caption: "Classic layout",
      status: "normal",
    });
    say("Sent you the shot.");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await waitFor(() => !!saved, "the copy to start");
    expect(readFileBase64).toHaveBeenCalledWith("/repo/shots/classic.png");
    expect(saveGeneratedImage).toHaveBeenCalledWith({
      data: "aGk=",
      name: "classic.png",
    });
    // Nothing the process said after the file has been handled yet.
    expect(shown(events)).toEqual([
      "Classic layout\n\n- [report.pdf](/repo/out/report.pdf)",
    ]);

    saved!();
    await turn;
    expect(events).toContainEqual({
      type: "image.generated",
      itemId: "toolu_send:0",
      path: "/store/copy.png",
      name: "classic.png",
      mimeType: "image/png",
      size: 2,
      alt: "Classic layout",
    });
    expect(shown(events)).toEqual([
      "Classic layout\n\n- [report.pdf](/repo/out/report.pdf)",
      "image:/store/copy.png",
      "Sent you the shot.",
    ]);
  });

  it("links a picture it could not copy", async () => {
    readFileBase64.mockRejectedValueOnce(new Error("No such file"));
    const { events, turn } = await startTurn("s1");
    sendFiles({ files: ["/gone/a.png", "/repo/b.png"], status: "normal" });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(shown(events)).toEqual([
      "image:/store/b.png",
      "- [a.png](/gone/a.png)",
    ]);
  });

  it("keeps two sends in the order they were made", async () => {
    const { events, turn } = await startTurn("s1");
    sendFiles({ files: ["/repo/one.png"], status: "normal" }, "toolu_1");
    sendFiles({ files: ["/repo/two.png"], caption: "Second" }, "toolu_2");
    say("Both sent.");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(shown(events)).toEqual([
      "image:/store/one.png",
      "Second",
      "image:/store/two.png",
      "Both sent.",
    ]);
  });

  it("keeps two sends answered in one message in order", async () => {
    const { events, turn } = await startTurn("s1");
    const use = (id: string, input: Record<string, unknown>) => ({
      type: "tool_use",
      id,
      name: "SendUserFile",
      input,
    });
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          use("toolu_a", { files: ["/repo/a.png"], caption: "First" }),
          use("toolu_b", { files: ["/repo/notes.md"], caption: "Second" }),
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: ["toolu_a", "toolu_b"].map((id) => ({
          type: "tool_result",
          tool_use_id: id,
          content: "delivered",
        })),
      },
    });
    say("Done.");
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(shown(events)).toEqual([
      "First",
      "image:/store/a.png",
      "Second\n\n- [notes.md](/repo/notes.md)",
      "Done.",
    ]);
  });

  it("still shows a later picture after one copy hung", async () => {
    saveGeneratedImage.mockImplementationOnce(() => new Promise(() => undefined));
    const { events, turn } = await startTurn("s1");
    vi.useFakeTimers();
    try {
      sendFiles({ files: ["/repo/stuck.png"], status: "normal" }, "toolu_1");
      await vi.advanceTimersByTimeAsync(4000);
      sendFiles({ files: ["/repo/fine.png"], status: "normal" }, "toolu_2");
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(0);
      await turn;
      expect(shown(events)).toEqual(["image:/store/fine.png"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("links a picture whose copy never ends, and shows the one queued behind it", async () => {
    let stuck: ((asset: { path: string; mimeType: string; size: number }) => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          stuck = resolve;
        }),
    );
    const { events, turn } = await startTurn("s1");
    vi.useFakeTimers();
    try {
      sendFiles({ files: ["/repo/stuck.png", "/repo/next.png"], status: "normal" });
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(20_000);
      await turn;
      expect(shown(events)).toEqual([
        "image:/store/next.png",
        "- [stuck.png](/repo/stuck.png)",
      ]);
      // The copy that turns up after all is not left behind in the store.
      stuck!({ path: "/store/stuck.png", mimeType: "image/png", size: 2 });
      await vi.advanceTimersByTimeAsync(0);
      expect(deleteGeneratedImages).toHaveBeenCalledWith(["/store/stuck.png"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("makes a late link a message of its own, not part of the reply", async () => {
    let fail: (() => void) | undefined;
    readFileBase64.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          fail = () => reject(new Error("gone"));
        }),
    );
    const { events, turn } = await startTurn("s1");
    vi.useFakeTimers();
    try {
      sendFiles({ files: ["/repo/gone.png"], status: "normal" });
      await vi.advanceTimersByTimeAsync(4000);
      say("Half a sen");
      fail!();
      await vi.advanceTimersByTimeAsync(0);
      say("tence.");
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await turn;
      expect(shown(events)).toEqual([
        "Half a sen",
        "- [gone.png](/repo/gone.png)",
        "tence.",
      ]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("lets the chat go on when a copy hangs, and adds the picture late", async () => {
    let saved: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          saved = () =>
            resolve({ path: "/store/slow.png", mimeType: "image/png", size: 2 });
        }),
    );
    const { events, turn } = await startTurn("s1");
    vi.useFakeTimers();
    try {
      sendFiles({ files: ["/repo/slow.png"], status: "normal" });
      say("Carrying on.");
      emit({ type: "result", subtype: "success", session_id: "sess_1" });
      await vi.advanceTimersByTimeAsync(3999);
      expect(shown(events)).toEqual([]);
      await vi.advanceTimersByTimeAsync(1);
      await turn;
      expect(shown(events)).toEqual(["Carrying on."]);
      saved!();
      await vi.advanceTimersByTimeAsync(0);
      expect(shown(events)).toEqual(["Carrying on.", "image:/store/slow.png"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the copy of a picture when the chat was stopped meanwhile", async () => {
    let saved: (() => void) | undefined;
    saveGeneratedImage.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          saved = () =>
            resolve({ path: "/store/late.png", mimeType: "image/png", size: 2 });
        }),
    );
    const { events, turn } = await startTurn("s1");
    sendFiles({ files: ["/repo/late.png"], status: "normal" });
    await waitFor(() => !!saved, "the copy to start");
    void turn.catch(() => undefined);
    await stopClaudeSession("s1");
    saved!();
    await waitFor(
      () => deleteGeneratedImages.mock.calls.length > 0,
      "the copy to be removed",
    );
    expect(deleteGeneratedImages).toHaveBeenCalledWith(["/store/late.png"]);
    expect(events.some((event) => event.type === "image.generated")).toBe(false);
  });

  it("shows nothing for a send that failed", async () => {
    const { events, turn } = await startTurn("s1");
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_use",
            id: "toolu_bad",
            name: "SendUserFile",
            input: { files: ["/repo/a.png"], caption: "Nope" },
          },
        ],
      },
    });
    emit({
      type: "user",
      session_id: "sess_1",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "toolu_bad",
            content: "File not found",
            is_error: true,
          },
        ],
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    expect(saveGeneratedImage).not.toHaveBeenCalled();
    expect(shown(events)).toEqual([]);
  });

  it("puts a command only on Bash, not on tools that merely sound like a shell", async () => {
    const { events, turn } = await startTurn("s1");
    const names = ["SlashCommand", "mcp__redis__run_command", "Bash"];
    emit({
      type: "assistant",
      session_id: "sess_1",
      message: {
        content: names.map((name) => ({
          type: "tool_use",
          id: `toolu_${name}`,
          name,
          input: { command: "git push" },
        })),
      },
    });
    emit({ type: "result", subtype: "success", session_id: "sess_1" });
    await turn;
    const started = (name: string) => events.find(
      (event) => event.type === "tool.started" && event.callId === `toolu_${name}`,
    );
    expect(started("SlashCommand")).toBeDefined();
    expect(started("SlashCommand")).not.toHaveProperty("command");
    expect(started("mcp__redis__run_command")).toBeDefined();
    expect(started("mcp__redis__run_command")).not.toHaveProperty("command");
    expect(started("Bash")).toMatchObject({ command: "git push" });
  });
});

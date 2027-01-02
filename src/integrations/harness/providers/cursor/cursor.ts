import { cancelWaitingStart, spawnForTurn, startForTurn } from "../../core/turnStart";
import { habitReadOption } from "../../core/habitAppRead";
import { TurnNotReadyError } from "../../core/types";
import { nativeModelId } from "../../../../features/sessions/model/models";
import { AcpSubagents } from "../../core/acpSubagents";
import type {
  RuntimeMode,
  TurnMetrics,
} from "../../../../features/sessions/model/session";
import { promptBlocks } from "../../../../features/sessions/model/attachments";
import {
  isTaskListToolName,
  taskListFromToolInput,
} from "../../../../features/sessions/model/taskList";
import { AcpClient, type AcpHandlers } from "../../core/acp";
import {
  killChild,
  resolveCursorBinary,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  readStoredCursorToolCalls,
  readStoredCursorSubagentRuns,
  type StoredCursorToolCall,
  type StoredCursorSubagentRun,
} from "./cursorStore";
import {
  cursorAgentLabel,
  cursorSubagentEvents,
  kindFromCursorToolName,
} from "./cursorSubagents";
import { stopCursorTitleGeneration } from "./cursorTitle";
import type {
  ApprovalDecision,
  HarnessEvent,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import {
  CUSTOM_OPTION_ID,
  questionPromptTitle,
  questionsFromUnknown,
  type UserQuestion,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import {
  agentToolTitle,
  composeToolTitle,
  extractSearchQuery,
  extractShellCommand,
  extractSkillName,
  extractToolPreview,
  isAgentTool,
  isAgentToolName,
  isWeakToolTitle,
  mergeToolPreview,
  extractShellScript,
} from "../../core/preview";
import { shellEventFields } from "../../core/shellCommand";
import { shellCommandOf } from "../../core/shellIntent";

type SessionConfigOption = {
  id: string;
  category?: string;
  currentValue?: string | boolean;
};

type SessionSetupResult = {
  sessionId?: string;
  configOptions?: unknown;
};

type PendingToolEnrichment = {
  kind?: string;
  attempts: number;
};

type Live = {
  habitAppCli?: string;
  subagents: AcpSubagents;
  acp: AcpClient;
  acpSessionId: string;
  cwd: string;
  modelConfigId: string;
  configOptions: SessionConfigOption[];
  muteUpdates: boolean;
  cancelled: boolean;
  runtimeMode: RuntimeMode;
  planning: boolean;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, (decision: ApprovalDecision) => void>;
  questions: Map<number, (reply: UserQuestionReply) => void>;
  enrichedTools: Set<string>;
  pendingToolEnrichments: Map<string, PendingToolEnrichment>;
  toolEnrichmentTimer?: ReturnType<typeof setTimeout>;
  toolEnrichmentRunning: boolean;
  toolStatuses: Map<string, string>;
  taskListTools: Set<string>;
  agentTools: Map<string, string>;
  backgroundAgentTools: Set<string>;
  subagentRuns: Map<string, StoredCursorSubagentRun>;
  subagentRevisions: Record<string, string>;
  subagentGeneration: number;
  subagentFinalPolls: number;
  subagentTimer?: ReturnType<typeof setTimeout>;
  subagentRefresh?: Promise<void>;
  promptActive: boolean;
  /** Cursor reports the session's cumulative cost. Null after session/load
   * until the first reading, which only sets the baseline (never double count). */
  lastCostUsd: number | null;
  turnCostUsd?: number;
  turns: Promise<void>;
};

type Resume = {
  acpSessionId: string;
  cwd: string;
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();

type Start = {
  stopped: boolean;
  acp?: AcpClient;
};

const startingByThread = new Map<string, Start>();

function beginStart(sessionId: string): Start {
  const start: Start = { stopped: false };
  startingByThread.set(sessionId, start);
  return start;
}

function endStart(sessionId: string, start: Start): void {
  if (startingByThread.get(sessionId) === start) {
    startingByThread.delete(sessionId);
  }
}

const CLIENT_CAPABILITIES = {
  fs: { readTextFile: false, writeTextFile: false },
  terminal: false,
  _meta: { parameterizedModelPicker: true },
};

export async function sendCursorTurn(input: SendTurnInput): Promise<void> {
  const start = beginStart(input.sessionId);
  let live: Live | null;
  try {
    live = await startForTurn(input, ensureLive(input, start));
  } catch (error) {
    endStart(input.sessionId, start);
    cancelledThreads.delete(input.sessionId);
    if (start.stopped) return;
    throw error;
  }
  endStart(input.sessionId, start);
  const cancelled = cancelledThreads.delete(input.sessionId);
  if (cancelled || start.stopped || !live) return;

  live.onEvent = input.onEvent;
  live.runtimeMode = input.runtimeMode;
  live.planning = input.intent === "plan";
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      // Set with its own turn: a queued habit must not grant the running one.
      live.habitAppCli = input.habitAppCli;
      live.cancelled = false;
      live.muteUpdates = false;
      scheduleCursorToolEnrichment(live, 0);
      try {
        await applyModelSelection(live, input);
        if (live.cancelled) return;
        await prompt(live, input);
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      } finally {
        live.habitAppCli = undefined;
      }
    });
  await live.turns;
}

export async function steerCursorTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live?.promptActive || live.cancelled) throw new TurnNotReadyError("No active Cursor prompt");

  const blocks = promptBlocks(input.text, input.attachments);
  if (blocks.length === 0) return;

  const params = {
    sessionId: live.acpSessionId,
    prompt: blocks,
  };
  try {
    await live.acp.notify("session/steer", params);
  } catch {
    await live.acp.notify("_session/steer", params);
  }
}

export function respondCursorApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
) {
  liveByThread.get(sessionId)?.approvals.get(requestId)?.(decision);
}

export function respondCursorQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
) {
  liveByThread.get(sessionId)?.questions.get(requestId)?.(reply);
}

/** Abort the in-flight prompt without tearing down the ACP session. */
export async function cancelCursorTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    if (!cancelWaitingStart(sessionId)) {
      cancelledThreads.add(sessionId);
    }
    return;
  }
  // The stopped turn's cost was still spent; report it before muting.
  if (live.promptActive && live.turnCostUsd != null && live.turnCostUsd > 0) {
    live.onEvent({ type: "turn.metrics", costUsd: live.turnCostUsd, final: true });
  }
  live.cancelled = true;
  live.muteUpdates = true;
  live.promptActive = false;
  live.turnCostUsd = undefined;
  retireCursorSubagentPolling(live);
  live.taskListTools.clear();
  live.agentTools.clear();
  live.backgroundAgentTools.clear();
  if (live.toolEnrichmentTimer) clearTimeout(live.toolEnrichmentTimer);
  live.toolEnrichmentTimer = undefined;
  for (const [, resolve] of live.approvals) resolve("deny");
  live.approvals.clear();
  for (const [, resolve] of live.questions) resolve({ kind: "skipped" });
  live.questions.clear();
  await live.acp
    .notify("session/cancel", { sessionId: live.acpSessionId })
    .catch(() => undefined);
  live.acp.rejectPending(new Error("cancelled"));
}

/** A message the app dropped leaves a stale Stop. A send already starting still needs it. */
export function forgetCursorEarlyStop(sessionId: string): void {
  if (!startingByThread.has(sessionId)) cancelledThreads.delete(sessionId);
}

/** Kill the Cursor process but keep the ACP session id so we can session/load. */
export async function stopCursorSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const start = startingByThread.get(sessionId);
  if (start) {
    start.stopped = true;
    start.acp?.close(new Error("Cursor start stopped"));
  }
  await teardownCursorSession(sessionId);
}

async function teardownCursorSession(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.promptActive = false;
    live.turnCostUsd = undefined;
    retireCursorSubagentPolling(live);
    if (live.toolEnrichmentTimer) clearTimeout(live.toolEnrichmentTimer);
    live.pendingToolEnrichments.clear();
    live.agentTools.clear();
    live.backgroundAgentTools.clear();
    for (const [, resolve] of live.approvals) resolve("deny");
    live.approvals.clear();
    for (const [, resolve] of live.questions) resolve({ kind: "skipped" });
    live.questions.clear();
  }
  live?.acp.close();
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

/** Delete or idle detach — drop the Cursor conversation too. */
export async function forgetCursorSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopCursorSession(sessionId);
  await stopCursorTitleGeneration(sessionId);
}

/** Seed ACP resume state for a restored Clupiler session. */
export function bindCursorSession(
  threadId: string,
  acpSessionId: string,
  cwd: string,
): void {
  const sessionId = acpSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { acpSessionId: sessionId, cwd });
}

async function ensureLive(
  input: SendTurnInput,
  start?: Start,
): Promise<Live | null> {
  const stopped = () => start?.stopped === true;
  const existing = liveByThread.get(input.sessionId);
  if (existing && existing.cwd === input.cwd) {
    existing.onEvent = input.onEvent;
    existing.runtimeMode = input.runtimeMode;
    existing.planning = input.intent === "plan";
    return existing;
  }
  if (existing) {
    resumeByThread.delete(input.sessionId);
    await teardownCursorSession(input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canLoad = resume != null && resume.cwd === input.cwd;
  if (resume && resume.cwd !== input.cwd) {
    resumeByThread.delete(input.sessionId);
  }

  const { path } = await resolveCursorBinary();
  if (stopped() || cancelledThreads.has(input.sessionId)) {
    return null;
  }
  const handlers: AcpHandlers = {};
  const acp = new AcpClient(input.sessionId, handlers);
  const abortStart = async (): Promise<null> => {
    acp.close(new Error("Cursor start stopped"));
    unwatchChild(input.sessionId);
    await killChild(input.sessionId).catch(() => undefined);
    return null;
  };
  const liveRef: { current: Live | null } = { current: null };
  const muteGate = { current: false };

  // Cumulative cost seen while a loaded session replays its history.
  let replayCostUsd: number | undefined;
  handlers.onNotification = (method, params) => {
    if (muteGate.current) {
      const update = asRecord(asRecord(params)?.update);
      if (update && (update.sessionUpdate ?? update.session_update ?? update.type) === "usage_update") {
        replayCostUsd = usdCostAmount(update.cost) ?? replayCostUsd;
      }
      return;
    }
    const live = liveRef.current;
    if (!live || live.muteUpdates) return;
    handleNotification(live, method, params);
  };
  handlers.onRequest = (id, method, params) => {
    const live = liveRef.current;
    if (!live) return;
    void handleRequest(live, id, method, params);
  };

  watchChild(
    input.sessionId,
    (line) => acp.pushLine(line),
    (code) => {
      acp.close(new Error("Cursor CLI exited"));
      liveByThread.delete(input.sessionId);
      const live = liveRef.current;
      if (live) {
        live.promptActive = false;
        retireCursorSubagentPolling(live);
      }
      if (!live?.muteUpdates) {
        (live?.onEvent ?? input.onEvent)({ type: "session.ended", code });
      }
    },
  );

  if (start) start.acp = acp;
  await spawnForTurn(
    input,
    input.sessionId,
    path,
    ["acp"],
    input.cwd,
    undefined,
    "cursor",
  );
  if (stopped()) return abortStart();

  try {
    await acp.request("initialize", {
      protocolVersion: 1,
      clientCapabilities: CLIENT_CAPABILITIES,
      clientInfo: { name: "monocode", version: "0.1.0" },
    });
    await acp
      .request("authenticate", { methodId: "cursor_login" })
      .catch(() => undefined);

    let setup: SessionSetupResult | undefined;
    let acpSessionId: string | undefined;
    let didLoad = false;

    if (canLoad && resume) {
      muteGate.current = true;
      try {
        setup = await acp.request<SessionSetupResult>("session/load", {
          sessionId: resume.acpSessionId,
          cwd: input.cwd,
          mcpServers: [],
        });
        acpSessionId = resume.acpSessionId;
        didLoad = true;
      } catch {
        setup = undefined;
        acpSessionId = undefined;
        didLoad = false;
      } finally {
        muteGate.current = false;
      }
    }

    if (!acpSessionId) {
      setup = await acp.request<SessionSetupResult>("session/new", {
        cwd: input.cwd,
        mcpServers: [],
      });
      acpSessionId = setup.sessionId?.trim();
    }
    if (!acpSessionId) throw new Error("Cursor did not return a session id");
    if (stopped()) return abortStart();

    const live: Live = {
      subagents: new AcpSubagents(),
      acp,
      acpSessionId,
      cwd: input.cwd,
      modelConfigId: extractModelConfigId(setup),
      configOptions: readConfigOptions(setup?.configOptions),
      muteUpdates: didLoad,
      cancelled: false,
      runtimeMode: input.runtimeMode,
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      questions: new Map(),
      enrichedTools: new Set(),
      pendingToolEnrichments: new Map(),
      toolEnrichmentRunning: false,
      toolStatuses: new Map(),
      taskListTools: new Set(),
      agentTools: new Map(),
      backgroundAgentTools: new Set(),
      subagentRuns: new Map(),
      subagentRevisions: {},
      subagentGeneration: 0,
      subagentFinalPolls: 0,
      promptActive: false,
      lastCostUsd: didLoad ? (replayCostUsd ?? null) : 0,
      turns: Promise.resolve(),
    };
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      acpSessionId,
      cwd: input.cwd,
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: acpSessionId,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    acp.close(error instanceof Error ? error : new Error(String(error)));
    cancelledThreads.delete(input.sessionId);
    await teardownCursorSession(input.sessionId);
    if (stopped()) return null;
    throw error;
  }
}

async function applyModelSelection(
  live: Live,
  input: SendTurnInput,
): Promise<void> {
  const base = nativeModelId(input.model);
  const settings = input.modelSettings ?? {};

  try {
    await setConfigOption(live, live.modelConfigId, base);
  } catch {
    await live.acp
      .request("session/set_model", {
        sessionId: live.acpSessionId,
        modelId: base,
      })
      .catch(() => undefined);
  }

  for (const [settingId, value] of Object.entries(settings)) {
    const configId = resolveSettingConfigId(live.configOptions, settingId);
    if (!configId) continue;
    await setConfigOption(live, configId, value).catch(() => undefined);
  }
}

async function setConfigOption(
  live: Live,
  configId: string,
  value: string | boolean,
): Promise<void> {
  const current = live.configOptions.find((option) => option.id === configId);
  if (current && String(current.currentValue ?? "") === String(value)) return;

  const result = await live.acp.request<SessionSetupResult>(
    "session/set_config_option",
    {
      sessionId: live.acpSessionId,
      configId,
      value,
    },
  );
  if (result?.configOptions) {
    live.configOptions = readConfigOptions(result.configOptions);
    live.modelConfigId = extractModelConfigId(result) || live.modelConfigId;
  }
}

async function prompt(live: Live, input: SendTurnInput): Promise<void> {
  try {
    const blocks = promptBlocks(input.text, input.attachments);
    if (blocks.length === 0) return;
    live.agentTools.clear();
    retireCursorSubagentPolling(live);
    live.subagentRuns.clear();
    live.subagentRevisions = {};
    live.backgroundAgentTools.clear();
    live.taskListTools.clear();
    live.turnCostUsd = undefined;
    live.promptActive = true;
    const pending = live.acp.request("session/prompt", {
      sessionId: live.acpSessionId,
      prompt: blocks,
    });
    input.onAccepted?.();
    const result = await pending;
    live.promptActive = false;
    const turnCostUsd = live.turnCostUsd;
    live.turnCostUsd = undefined;
    if (live.cancelled) {
      live.backgroundAgentTools.clear();
      return;
    }
    // Final metrics go out before the refresh, so a cost reported while it
    // runs lands as a late cost on a turn already counted.
    // The turn cost is the larger of the result's figure and the updates seen;
    // the cumulative baseline moves past whatever the updates had not shown,
    // so the same total in a later usage_update is not counted again.
    const resultCostUsd = cursorTurnMetricsFromResult(result, undefined)?.costUsd;
    const costUsd =
      resultCostUsd != null && resultCostUsd > (turnCostUsd ?? 0) ? resultCostUsd : turnCostUsd;
    const metrics = cursorTurnMetricsFromResult(result, costUsd);
    if (costUsd != null && live.lastCostUsd != null) {
      live.lastCostUsd += costUsd - (turnCostUsd ?? 0);
    }
    if (metrics && !live.muteUpdates) live.onEvent({ type: "turn.metrics", ...metrics, final: true });
    settleCursorBackgroundAgents(live, "completed");
    await refreshCursorSubagents(live);
    if (live.cancelled || live.muteUpdates) return;
    live.subagentFinalPolls = 3;
    scheduleCursorSubagents(live, 500);
    live.onEvent({ type: "message.completed" });
    live.onEvent({ type: "reasoning.completed" });
    wakeCursorToolEnrichment(live);
  } catch (error) {
    live.promptActive = false;
    const spent = live.turnCostUsd;
    live.turnCostUsd = undefined;
    if (live.cancelled) return;
    // The failed turn's cost was still spent.
    if (spent != null && spent > 0 && !live.muteUpdates) {
      live.onEvent({ type: "turn.metrics", costUsd: spent, final: true });
    }
    settleCursorBackgroundAgents(live, "failed");
    live.onEvent({
      type: "session.error",
      message: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }
}

function handleNotification(live: Live, method: string, params: unknown) {
  if (method === "session/update") {
    handleSessionUpdate(live, params);
    return;
  }
  if (isCursorTodoUpdate(method)) {
    emitCursorTodoUpdate(live, params);
  }
  if (method === "cursor/task") handleCursorTask(live, params);
}

async function handleRequest(
  live: Live,
  id: number,
  method: string,
  params: unknown,
) {
  if (method === "session/request_permission") {
    await handlePermission(live, id, params);
    return;
  }
  if (method === "cursor/ask_question") {
    await handleAskQuestion(live, id, params);
    return;
  }
  if (method === "cursor/create_plan") {
    const rec = asRecord(params);
    const plan = typeof rec?.plan === "string" ? rec.plan : "";
    if (plan) live.onEvent({ type: "plan", text: plan });
    await live.acp.respond(id, { outcome: { outcome: "accepted" } });
    return;
  }
  if (isCursorTodoUpdate(method)) {
    emitCursorTodoUpdate(live, params);
    await live.acp.respond(id, {}).catch(() => undefined);
    return;
  }
  if (method === "cursor/task") {
    handleCursorTask(live, params);
    await live.acp.respond(id, {}).catch(() => undefined);
    return;
  }
  await live.acp.respond(id, {}).catch(() => undefined);
}

function isCursorTodoUpdate(method: string): boolean {
  return method === "cursor/update_todos" || method === "_cursor/update_todos";
}

function emitCursorTodoUpdate(live: Live, params: unknown): void {
  const rec = asRecord(params);
  const callId = rec
    ? (stringField(rec, "toolCallId") ?? stringField(rec, "tool_call_id"))
    : undefined;
  if (callId) {
    live.taskListTools.add(callId);
    live.onEvent({ type: "tool.updated", callId, kind: "tasks" });
  }
  const items = taskListFromToolInput("updateTodos", params);
  if (!items) return;
  live.onEvent({
    type: "tasks.updated",
    items,
    ...(rec?.merge === true ? { merge: true } : {}),
  });
}

function handleCursorTask(live: Live, params: unknown): void {
  const task = asRecord(params);
  if (!task) return;
  const callId =
    stringField(task, "toolCallId") ?? stringField(task, "tool_call_id");
  if (!callId || (!live.promptActive && !live.agentTools.has(callId))) return;

  const agentId = stringField(task, "agentId") ?? stringField(task, "agent_id");
  const durationMs =
    numberField(task, "durationMs") ?? numberField(task, "duration_ms");
  const background =
    live.backgroundAgentTools.has(callId) ||
    (!!agentId && durationMs === undefined);
  const title = cursorAgentTitle(task, undefined, live.agentTools.get(callId));
  live.agentTools.set(callId, title);
  if (background) live.backgroundAgentTools.add(callId);
  const status = background
    ? "in_progress"
    : (live.toolStatuses.get(callId) ??
      (durationMs === undefined ? "in_progress" : "completed"));
  live.toolStatuses.set(callId, status);
  live.onEvent({
    type: "tool.updated",
    callId,
    title,
    kind: "agent",
    status,
    ...(background ? { detail: cursorSubagentDetail(task) } : {}),
    ...(stringField(task, "model")
      ? { agentModel: stringField(task, "model") }
      : {}),
  });
  // A completion notification often carries the first useful description.
  const cached = live.subagentRuns.get(callId);
  if (cached)
    for (const event of cursorSubagentEvents(cached, title))
      live.onEvent(event);
  scheduleCursorSubagents(live, 0);
  if (!cursorAgentLabel(title))
    queueCursorToolEnrichment(live, callId, "agent");
}

async function handleAskQuestion(live: Live, id: number, params: unknown) {
  const rec = asRecord(params);
  const questions = questionsFromUnknown(params);
  const title =
    (typeof rec?.title === "string" && rec.title.trim()) ||
    questionPromptTitle(questions);
  const callId =
    typeof rec?.toolCallId === "string"
      ? rec.toolCallId
      : typeof rec?.tool_call_id === "string"
        ? rec.tool_call_id
        : undefined;
  live.onEvent({
    type: "question.asked",
    requestId: id,
    title,
    questions,
    ...(callId ? { callId } : {}),
  });

  const reply = await new Promise<UserQuestionReply>((resolve) => {
    live.questions.set(id, resolve);
  });
  live.questions.delete(id);
  live.onEvent({
    type: "question.resolved",
    requestId: id,
    decision: reply.kind,
  });

  await live.acp
    .respond(id, cursorAskQuestionResponse(reply, questions))
    .catch(() => undefined);
}

function cursorAskQuestionResponse(
  reply: UserQuestionReply,
  questions: UserQuestion[],
): Record<string, unknown> {
  if (reply.kind !== "answered") {
    return { outcome: { outcome: "skipped", reason: "User skipped" } };
  }
  return {
    outcome: {
      outcome: "answered",
      answers: questions.map((question) => ({
        questionId: question.id,
        selectedOptionIds: (reply.answers[question.id] ?? []).filter(
          (optionId) => optionId !== CUSTOM_OPTION_ID,
        ),
      })),
    },
  };
}

async function handlePermission(live: Live, id: number, params: unknown) {
  const rec = asRecord(params);
  const subject = asRecord(rec?.subject);
  const tool =
    asRecord(rec?.toolCall) ??
    asRecord(subject?.toolCall) ??
    asRecord(subject) ??
    rec ??
    {};
  const command = stringField(subject ?? {}, "command");
  const rawCommand =
    command ??
    extractShellCommand(tool.rawInput, tool.raw_input, tool.input, subject);
  const kind = stringField(tool, "kind") ?? stringField(subject ?? {}, "kind");
  const preview = mergeToolPreview(
    extractToolPreview(tool, tool),
    subject ? extractToolPreview(subject, subject) : undefined,
  );
  const title =
    composeToolTitle({
      kind,
      title:
        toolLabel(tool, subject ?? tool) ??
        command ??
        stringField(rec ?? {}, "title"),
      command: rawCommand,
      skill: extractSkillName(
        tool.rawInput,
        tool.raw_input,
        tool.input,
        subject,
      ),
      path: preview?.path,
      query:
        preview?.query ??
        extractSearchQuery(tool) ??
        extractSearchQuery(subject),
      previewKind: preview?.kind,
    }) || "Permission";
  const callId =
    stringField(tool, "toolCallId") ??
    stringField(tool, "tool_call_id") ??
    stringField(rec ?? {}, "toolCallId") ??
    stringField(subject ?? {}, "toolCallId");
  if (callId) {
    const shownStatus = live.toolStatuses.get(callId);
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind,
      status: shownStatus,
      preview,
      ...shellEventFields(
        kind,
        command ?? title,
        command
          ? shellCommandOf(command)
          : extractShellScript(
              tool.rawInput,
              tool.raw_input,
              tool.input,
              subject,
            ),
      ),
    });
    if (preview?.path || preview?.query) {
      live.enrichedTools.add(callId);
      live.pendingToolEnrichments.delete(callId);
    } else if (needsCursorToolEnrichment(kind, title, preview)) {
      queueCursorToolEnrichment(live, callId, kind);
    }
  }

  const options = Array.isArray(rec?.options) ? rec.options : [];
  const optionIds = options
    .map((item) => asRecord(item)?.optionId)
    .filter((value): value is string => typeof value === "string");

  if (live.planning) {
    const normalized = (preview?.kind ?? kind ?? "").toLowerCase();
    const readOnly = normalized === "read" || normalized === "search";
    const optionId = readOnly
      ? pickOption(optionIds, ["allow-once", "allow_once", "allow"])
      : pickOption(optionIds, ["reject-once", "reject_once", "reject-always"]);
    await live.acp.respond(id, {
      outcome: {
        outcome: "selected",
        optionId: optionId ?? (readOnly ? "allow-once" : "reject-once"),
      },
    });
    return;
  }

  const auto = habitReadOption(live.habitAppCli, params) ??
    pickAutoOption(live.runtimeMode, kind, optionIds);
  if (auto) {
    await live.acp.respond(id, {
      outcome: { outcome: "selected", optionId: auto },
    });
    return;
  }

  live.onEvent({
    type: "approval.requested",
    requestId: id,
    title,
    kind,
    callId,
    preview,
  });

  const decision = await new Promise<ApprovalDecision>((resolve) => {
    live.approvals.set(id, resolve);
  });
  live.approvals.delete(id);
  live.onEvent({ type: "approval.resolved", requestId: id, decision });

  const optionId =
    decision === "allow"
      ? pickOption(optionIds, [
          "allow-once",
          "allow_once",
          "allow-always",
          "allow_always",
        ])
      : pickOption(optionIds, ["reject-once", "reject_once", "reject-always"]);

  await live.acp.respond(id, {
    outcome: {
      outcome: "selected",
      optionId:
        optionId ?? (decision === "allow" ? "allow-once" : "reject-once"),
    },
  });
}

function handleSessionUpdate(live: Live, params: unknown) {
  const rec = asRecord(params);
  const update = asRecord(rec?.update) ?? rec;
  if (!update) return;
  const emit = (event: HarnessEvent) => {
    for (const routed of live.subagents.route(params, [event]))
      live.onEvent(routed);
  };
  const kind = String(
    update.sessionUpdate ?? update.session_update ?? update.type ?? "",
  );

  if (kind === "agent_message_chunk" || kind === "agent_message") {
    // Whole-message arrays contain distinct content blocks; chunks are exact deltas.
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_message" ? "\n" : "",
    );
    if (text) emit({ type: "message.delta", text });
    return;
  }
  if (kind === "agent_thought_chunk" || kind === "agent_thought") {
    const text = textFromContent(
      update.content ?? update.text,
      kind === "agent_thought" ? "\n" : "",
    );
    if (text) emit({ type: "reasoning.delta", text });
    return;
  }
  if (kind === "usage_update") {
    if (!live.subagents.isChild(params)) {
      handleUsageUpdate(live, update, emit);
    }
    return;
  }
  if (
    kind === "tool_call" ||
    kind === "tool_call_update" ||
    kind === "tool_call_content_chunk"
  ) {
    const tool =
      asRecord(update.toolCall) ?? asRecord(update.tool_call) ?? update;
    const callId = String(
      tool.toolCallId ??
        tool.tool_call_id ??
        update.toolCallId ??
        update.tool_call_id ??
        "",
    );
    if (!callId) return;
    const reportedKind =
      coerceMaybeString(update, "kind") ?? coerceMaybeString(tool, "kind");
    const status =
      coerceMaybeString(update, "status") ?? coerceMaybeString(tool, "status");
    const rawTitle = toolLabel(update, tool);
    const rawInput =
      update.rawInput ??
      tool.rawInput ??
      update.raw_input ??
      tool.raw_input ??
      update.input ??
      tool.input;
    const agent =
      live.agentTools.has(callId) ||
      isAgentTool(reportedKind, rawTitle) ||
      isCursorAgentInput(rawInput);
    const taskList =
      live.taskListTools.has(callId) ||
      isCursorTaskListInput(rawInput, rawTitle);
    if (taskList) live.taskListTools.add(callId);
    const toolKind = agent ? "agent" : taskList ? "tasks" : reportedKind;
    const detail = toolDetail(update, tool);
    const preview = extractToolPreview(update, tool);
    const rawCommand = extractShellCommand(
      update.rawInput,
      tool.rawInput,
      update.raw_input,
      tool.raw_input,
      update.input,
      tool.input,
    );
    const title = agent
      ? cursorAgentTitle(rawInput, rawTitle, live.agentTools.get(callId))
      : composeToolTitle({
          kind: toolKind,
          title: rawTitle,
          command: rawCommand,
          skill: extractSkillName(
            update.rawInput,
            tool.rawInput,
            update.raw_input,
            tool.raw_input,
            update.input,
            tool.input,
          ),
          path: preview?.path,
          query: preview?.query ?? extractSearchQuery(rawInput),
          previewKind: preview?.kind,
        }) || rawTitle;
    if (live.subagents.isChild(params)) {
      // The shared child route decides what is worth keeping on a step.
      // A child shell call is mirrored as agent.step, which has no command.
      emit({
        type: "tool.updated",
        callId,
        title,
        kind: toolKind,
        status,
        detail: toolOutput(update, tool),
        preview,
        ...shellEventFields(
          toolKind,
          rawTitle,
          extractShellScript(
            update.rawInput,
            tool.rawInput,
            update.raw_input,
            tool.raw_input,
            update.input,
            tool.input,
          ),
        ),
      });
      return;
    }
    if (agent && title) live.agentTools.set(callId, title);
    const background =
      agent &&
      status === "completed" &&
      cursorToolOutputIsBackground(update, tool);
    if (background) live.backgroundAgentTools.add(callId);
    const displayedStatus = background ? "in_progress" : status;
    if (displayedStatus) live.toolStatuses.set(callId, displayedStatus);
    emit({
      type: "tool.updated",
      callId,
      title,
      kind: toolKind,
      status: displayedStatus,
      ...(agent && stringField(asRecord(rawInput) ?? {}, "model")
        ? { agentModel: stringField(asRecord(rawInput) ?? {}, "model") }
        : {}),
      detail,
      preview,
      ...shellEventFields(
        toolKind,
        rawTitle,
        extractShellScript(
          update.rawInput,
          tool.rawInput,
          update.raw_input,
          tool.raw_input,
          update.input,
          tool.input,
        ),
      ),
    });
    if (agent) {
      const cached = live.subagentRuns.get(callId);
      if (cached)
        for (const event of cursorSubagentEvents(cached, title))
          live.onEvent(event);
      scheduleCursorSubagents(live, 0);
    }
    if (needsCursorToolEnrichment(toolKind, title, preview)) {
      queueCursorToolEnrichment(live, callId, toolKind);
    } else if (live.pendingToolEnrichments.has(callId)) {
      live.pendingToolEnrichments.delete(callId);
      live.enrichedTools.add(callId);
    }
  }
}

function isCursorAgentInput(value: unknown): boolean {
  const input = asRecord(value);
  if (!input) return false;
  const name =
    stringField(input, "_toolName") ??
    stringField(input, "toolName") ??
    stringField(input, "tool_name") ??
    stringField(input, "name");
  return !!name && isAgentToolName(name);
}

function isCursorTaskListInput(
  value: unknown,
  title: string | undefined,
): boolean {
  const input = asRecord(value);
  const name = input
    ? (stringField(input, "_toolName") ??
      stringField(input, "toolName") ??
      stringField(input, "tool_name") ??
      stringField(input, "name"))
    : undefined;
  const normalized = name?.replace(/[\s_-]+/g, "").toLowerCase();
  return (
    (!!normalized && isTaskListToolName(normalized)) ||
    /^update todos\b/i.test(title ?? "")
  );
}

function cursorAgentTitle(
  rawInput: unknown,
  rawTitle: string | undefined,
  existing: string | undefined,
): string {
  const input = asRecord(rawInput);
  const description = input
    ? cursorAgentLabel(stringField(input, "description"))
    : undefined;
  if (description) return description;
  const name = cursorAgentLabel(existing) ?? cursorAgentLabel(rawTitle);
  if (name) return name;
  const inferred = input ? agentToolTitle(input) : undefined;
  return cursorAgentLabel(inferred) ?? "Subagent";
}

function retireCursorSubagentPolling(live: Live): void {
  if (live.subagentTimer) clearTimeout(live.subagentTimer);
  live.subagentTimer = undefined;
  live.subagentFinalPolls = 0;
  live.subagentGeneration += 1;
}

function scheduleCursorSubagents(live: Live, delay: number): void {
  if (
    live.muteUpdates ||
    live.subagentTimer ||
    live.subagentRefresh ||
    !live.agentTools.size
  )
    return;
  live.subagentTimer = setTimeout(() => {
    live.subagentTimer = undefined;
    void refreshCursorSubagents(live);
  }, delay);
}

function refreshCursorSubagents(live: Live): Promise<void> {
  if (live.subagentRefresh) return live.subagentRefresh;
  if (live.muteUpdates || !live.agentTools.size) return Promise.resolve();
  const generation = live.subagentGeneration;
  const job = (async () => {
    const runs = await readStoredCursorSubagentRuns(
      live.acpSessionId,
      [...live.agentTools.keys()].slice(-256),
      live.subagentRevisions,
    ).catch(() => []);
    if (live.muteUpdates || live.subagentGeneration !== generation) return;
    for (const run of runs) {
      if (!live.agentTools.has(run.toolCallId)) continue;
      live.subagentRevisions[run.agentId] = run.revision;
      live.subagentRuns.set(run.toolCallId, run);
      for (const event of cursorSubagentEvents(
        run,
        live.agentTools.get(run.toolCallId),
      ))
        live.onEvent(event);
    }
  })().finally(() => {
    live.subagentRefresh = undefined;
    if (live.subagentGeneration !== generation) {
      if (live.promptActive) scheduleCursorSubagents(live, 0);
      return;
    }
    if (live.promptActive) scheduleCursorSubagents(live, 1_000);
    else if (live.subagentFinalPolls > 0) {
      live.subagentFinalPolls -= 1;
      scheduleCursorSubagents(live, 500);
    }
  });
  live.subagentRefresh = job;
  return job;
}

function cursorToolOutputIsBackground(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): boolean {
  for (const value of [
    update.rawOutput,
    tool.rawOutput,
    update.raw_output,
    tool.raw_output,
  ]) {
    const output = asRecord(value);
    if (output?.isBackground === true || output?.is_background === true) {
      return true;
    }
  }
  return false;
}

function cursorSubagentDetail(
  task: Record<string, unknown>,
): string | undefined {
  const type = task.subagentType ?? task.subagent_type;
  if (typeof type === "string" && type && type !== "unspecified") {
    return `${type.replace(/[_-]+/g, " ")} subagent`;
  }
  const custom = asRecord(type)?.custom;
  if (typeof custom === "string" && custom.trim()) {
    return `${custom.trim().replace(/[_-]+/g, " ")} subagent`;
  }
  return undefined;
}

function settleCursorBackgroundAgents(
  live: Live,
  status: "completed" | "failed",
): void {
  for (const callId of live.backgroundAgentTools) {
    live.toolStatuses.set(callId, status);
    live.onEvent({
      type: "tool.updated",
      callId,
      title: live.agentTools.get(callId),
      kind: "agent",
      status,
      ...(status === "failed" ? { detail: "Subagent failed." } : {}),
    });
  }
  live.backgroundAgentTools.clear();
}

const TOOL_ENRICH_MAX_ATTEMPTS = 20;

function needsCursorToolEnrichment(
  kind: string | undefined,
  title: string | undefined,
  preview: ReturnType<typeof extractToolPreview>,
): boolean {
  const key = (kind ?? "").toLowerCase();
  if (key === "agent") return !cursorAgentLabel(title);
  if (
    key === "execute" ||
    key === "think" ||
    key === "fetch" ||
    key === "skill"
  )
    return false;
  if (preview?.path || preview?.query) return false;
  if (key === "read" || key === "search" || key === "edit" || key === "write") {
    return true;
  }
  return !title || isWeakToolTitle(title);
}

function queueCursorToolEnrichment(
  live: Live,
  callId: string,
  kind?: string,
): void {
  if (live.enrichedTools.has(callId)) return;
  const pending = live.pendingToolEnrichments.get(callId);
  live.pendingToolEnrichments.set(callId, {
    kind: kind ?? pending?.kind,
    attempts: pending?.attempts ?? 0,
  });
  scheduleCursorToolEnrichment(live, 0);
}

function scheduleCursorToolEnrichment(live: Live, delay: number): void {
  if (
    live.muteUpdates ||
    live.toolEnrichmentRunning ||
    live.toolEnrichmentTimer ||
    live.pendingToolEnrichments.size === 0
  ) {
    return;
  }
  live.toolEnrichmentTimer = setTimeout(() => {
    live.toolEnrichmentTimer = undefined;
    void refreshCursorToolEnrichments(live);
  }, delay);
}

function wakeCursorToolEnrichment(live: Live): void {
  if (live.toolEnrichmentTimer) clearTimeout(live.toolEnrichmentTimer);
  live.toolEnrichmentTimer = undefined;
  scheduleCursorToolEnrichment(live, 0);
}

async function refreshCursorToolEnrichments(live: Live): Promise<void> {
  if (
    live.muteUpdates ||
    live.toolEnrichmentRunning ||
    live.pendingToolEnrichments.size === 0
  ) {
    return;
  }
  live.toolEnrichmentRunning = true;
  const callIds = [...live.pendingToolEnrichments.keys()].slice(0, 256);
  try {
    const storedCalls = await readStoredCursorToolCalls(
      live.acpSessionId,
      callIds,
    ).catch(() => []);
    if (live.muteUpdates) return;

    for (const stored of storedCalls) {
      const pending = live.pendingToolEnrichments.get(stored.toolCallId);
      if (!pending) continue;
      if (applyStoredCursorToolCall(live, stored, pending.kind)) {
        live.pendingToolEnrichments.delete(stored.toolCallId);
      }
    }

    for (const callId of callIds) {
      const pending = live.pendingToolEnrichments.get(callId);
      if (!pending) continue;
      const attempts = pending.attempts + 1;
      if (attempts >= TOOL_ENRICH_MAX_ATTEMPTS) {
        live.pendingToolEnrichments.delete(callId);
      } else {
        live.pendingToolEnrichments.set(callId, { ...pending, attempts });
      }
    }
  } finally {
    live.toolEnrichmentRunning = false;
    scheduleCursorToolEnrichment(live, toolEnrichmentDelay(live));
  }
}

function applyStoredCursorToolCall(
  live: Live,
  stored: StoredCursorToolCall,
  kind?: string,
): boolean {
  const mappedKind = kindFromCursorToolName(stored.toolName, kind);
  const recovered = {
    kind: mappedKind,
    name: stored.toolName,
    rawInput: stored.args,
  };
  const preview = extractToolPreview(recovered, recovered);
  const rawCommand = extractShellCommand(stored.args);
  const title =
    mappedKind === "agent"
      ? cursorAgentTitle(
          stored.args,
          undefined,
          live.agentTools.get(stored.toolCallId),
        )
      : composeToolTitle({
          kind: mappedKind,
          title: toolLabel(recovered, recovered) ?? stored.toolName,
          command: rawCommand,
          skill: extractSkillName(stored.args),
          path: preview?.path,
          query: preview?.query ?? extractSearchQuery(stored.args),
          previewKind: preview?.kind,
        }) || stored.toolName;

  if (
    mappedKind === "agent"
      ? !cursorAgentLabel(title)
      : !preview?.path && !preview?.query && isWeakToolTitle(title)
  ) {
    return false;
  }

  live.enrichedTools.add(stored.toolCallId);
  if (mappedKind === "agent") live.agentTools.set(stored.toolCallId, title);
  const shownStatus = live.toolStatuses.get(stored.toolCallId);
  live.onEvent({
    type: "tool.updated",
    callId: stored.toolCallId,
    title,
    kind: mappedKind,
    status: shownStatus,
    preview,
    ...shellEventFields(
      mappedKind,
      stored.toolName,
      extractShellScript(stored.args),
    ),
  });
  const cached = live.subagentRuns.get(stored.toolCallId);
  if (mappedKind === "agent" && cached)
    for (const event of cursorSubagentEvents(cached, title))
      live.onEvent(event);
  return true;
}

function toolEnrichmentDelay(live: Live): number {
  let attempts = Number.POSITIVE_INFINITY;
  for (const pending of live.pendingToolEnrichments.values()) {
    attempts = Math.min(attempts, pending.attempts);
  }
  if (attempts < 4) return 100;
  if (attempts < 12) return 300;
  return 1_000;
}

function pickAutoOption(
  runtimeMode: RuntimeMode,
  kind: string | undefined,
  optionIds: string[],
): string | null {
  if (optionIds.length === 0) return null;
  const tool = (kind ?? "").toLowerCase();
  if (runtimeMode === "supervised") return null;
  if (
    runtimeMode === "auto-accept-edits" &&
    (tool === "execute" || tool === "other")
  ) {
    return null;
  }
  if (runtimeMode === "full-access") {
    return pickOption(optionIds, [
      "allow-always",
      "allow_always",
      "allow-once",
      "allow_once",
    ]);
  }
  return pickOption(optionIds, [
    "allow-once",
    "allow_once",
    "allow-always",
    "allow_always",
  ]);
}

function pickOption(optionIds: string[], preferred: string[]): string | null {
  for (const id of preferred) {
    if (optionIds.includes(id)) return id;
  }
  return null;
}

function readConfigOptions(raw: unknown): SessionConfigOption[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((item) => {
    const rec = asRecord(item);
    const id = String(rec?.id ?? rec?.configId ?? "").trim();
    if (!id) return [];
    return [
      {
        id,
        category: typeof rec?.category === "string" ? rec.category : undefined,
        currentValue:
          typeof rec?.currentValue === "string" ||
          typeof rec?.currentValue === "boolean"
            ? rec.currentValue
            : undefined,
      },
    ];
  });
}

function extractModelConfigId(setup: SessionSetupResult | undefined): string {
  const model = readConfigOptions(setup?.configOptions).find(
    (option) => option.category === "model" || option.id === "model",
  );
  return model?.id ?? "model";
}

function resolveSettingConfigId(
  options: SessionConfigOption[],
  settingId: string,
): string | undefined {
  const needle = settingId.trim().toLowerCase();
  const exact = options.find((option) => option.id.toLowerCase() === needle);
  if (exact) return exact.id;
  if (
    needle === "effort" ||
    needle === "reasoning" ||
    needle === "reasoning_effort"
  ) {
    return options.find(
      (option) =>
        option.id === "effort" ||
        option.id === "reasoning" ||
        (option.category === "thought_level" && option.id !== "thinking"),
    )?.id;
  }
  if (needle === "fast" || needle === "fastmode") {
    return options.find(
      (option) =>
        option.id === "fast" || option.id.toLowerCase().includes("fast"),
    )?.id;
  }
  if (needle === "thinking") {
    return options.find((option) => option.id === "thinking")?.id;
  }
  if (needle === "context" || needle === "contextwindow") {
    return options.find(
      (option) => option.id === "context" || option.id === "context_size",
    )?.id;
  }
  return undefined;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    return value as Record<string, unknown>;
  }
  return null;
}

function toolLabel(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  const kind = stringField(update, "kind") ?? stringField(tool, "kind");
  const named =
    humanField(update, "title") ??
    humanField(tool, "title") ??
    humanField(update, "name") ??
    humanField(tool, "name") ??
    humanField(update, "toolName") ??
    humanField(tool, "toolName") ??
    humanField(update, "tool_name") ??
    humanField(tool, "tool_name") ??
    metaLabel(update._meta ?? tool._meta);
  const fromInput = inputLabel(
    update.rawInput ??
      tool.rawInput ??
      update.raw_input ??
      tool.raw_input ??
      update.input ??
      tool.input,
  );
  const fromLocation =
    locationLabel(update.locations ?? tool.locations) ??
    contentPath(update.content ?? tool.content);

  if (named && !isWeakName(named)) return named;
  if (fromInput) return fromInput;
  if (fromLocation) return fromLocation;
  if (named) return named;
  return kindTitle(kind);
}

/**
 * What the call produced. A step that opens an error control wants the reason
 * it failed, and the request it was making is already its title, so the input
 * fallback below belongs to a top-level row and not to this.
 */
function toolOutput(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  const content =
    textFromContent(update.content, "\n") ||
    textFromContent(tool.content, "\n");
  if (content.trim()) return capToolDetail(content);
  const output = update.rawOutput ?? tool.rawOutput;
  if (typeof output === "string" && output.trim()) return capToolDetail(output);
  const outputText = textFromContent(output);
  if (outputText.trim()) return capToolDetail(outputText);
  return undefined;
}

function toolDetail(
  update: Record<string, unknown>,
  tool: Record<string, unknown>,
): string | undefined {
  return (
    toolOutput(update, tool) ??
    inputLabel(update.rawInput ?? tool.rawInput ?? update.input ?? tool.input)
  );
}

const MAX_TOOL_DETAIL_CHARS = 8_000;

function capToolDetail(value: string): string {
  const text = value.trim();
  if (text.length <= MAX_TOOL_DETAIL_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_DETAIL_CHARS)}\n…`;
}

function inputLabel(value: unknown): string | undefined {
  if (typeof value === "string" && value.trim()) {
    const text = value.trim();
    if (looksLikeCallId(text)) return undefined;
    if (text.startsWith("{") || text.startsWith("[")) {
      try {
        return inputLabel(JSON.parse(text));
      } catch {
        return text;
      }
    }
    return text;
  }
  const raw = asRecord(value);
  if (!raw) return undefined;

  const command = stringField(raw, "command");
  if (command) return command;

  const from = stringField(raw, "old_path") ?? stringField(raw, "from");
  const to =
    stringField(raw, "new_path") ??
    stringField(raw, "to") ??
    stringField(raw, "destination");
  if (from && to) return `${shortPath(from)} → ${shortPath(to)}`;

  const path =
    stringField(raw, "path") ??
    stringField(raw, "filePath") ??
    stringField(raw, "file_path") ??
    stringField(raw, "targetFile") ??
    stringField(raw, "target_file") ??
    stringField(raw, "relative_workspace_path") ??
    stringField(raw, "uri") ??
    stringField(raw, "url");
  if (path) return shortPath(path);

  const query =
    stringField(raw, "query") ??
    stringField(raw, "pattern") ??
    stringField(raw, "glob") ??
    stringField(raw, "glob_pattern") ??
    stringField(raw, "globPattern") ??
    stringField(raw, "search_term") ??
    stringField(raw, "searchTerm");
  const name = humanField(raw, "name") ?? humanField(raw, "toolName");
  if (name && query) return `${name} ${query}`;
  if (query) return query;

  const nested = inputLabel(
    raw.arguments ?? raw.args ?? raw.input ?? raw.params,
  );
  if (name && nested) return `${name} ${nested}`;
  if (nested) return nested;
  if (name) return name;
  return firstStringArg(raw);
}

function firstStringArg(raw: Record<string, unknown>): string | undefined {
  for (const [key, value] of Object.entries(raw)) {
    if (
      key === "name" ||
      key === "toolName" ||
      key === "kind" ||
      key === "type"
    ) {
      continue;
    }
    if (typeof value === "string" && value.trim() && !looksLikeCallId(value)) {
      const text = value.trim();
      if (text.length <= 200) return text;
    }
  }
  return undefined;
}

function contentPath(content: unknown): string | undefined {
  if (!Array.isArray(content)) {
    const rec = asRecord(content);
    const path = rec && stringField(rec, "path");
    return path ? shortPath(path) : undefined;
  }
  for (const item of content) {
    const rec = asRecord(item);
    const path =
      rec && (stringField(rec, "path") ?? contentPath(rec.content ?? rec.diff));
    if (path) return path;
  }
  return undefined;
}

function locationLabel(locations: unknown): string | undefined {
  if (!Array.isArray(locations)) return undefined;
  for (const item of locations) {
    const rec = asRecord(item);
    const path =
      rec &&
      (stringField(rec, "path") ??
        stringField(rec, "uri") ??
        stringField(rec, "file"));
    if (path) return shortPath(path);
  }
  return undefined;
}

function metaLabel(meta: unknown): string | undefined {
  const rec = asRecord(meta);
  if (!rec) return undefined;
  return (
    humanField(rec, "toolName") ??
    humanField(rec, "name") ??
    humanField(rec, "displayName")
  );
}

function humanField(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = stringField(rec, key);
  if (!value || looksLikeCallId(value)) return undefined;
  return value;
}

function kindTitle(kind: string | undefined): string | undefined {
  if (!kind?.trim()) return undefined;
  const key = kind.trim().toLowerCase();
  switch (key) {
    case "read":
      return "Read";
    case "edit":
      return "Edit";
    case "delete":
      return "Delete";
    case "move":
      return "Move";
    case "search":
      return "Find";
    case "execute":
    case "shell":
    case "bash":
      return "Shell";
    case "skill":
      return "Skill";
    case "think":
      return "Think";
    case "fetch":
      return "Fetch";
    case "other":
      return undefined;
    default:
      return key.replace(/^_/, "").replace(/[_-]+/g, " ");
  }
}

function isWeakName(value: string): boolean {
  return isWeakToolTitle(value);
}

function looksLikeCallId(value: string): boolean {
  const text = value.trim();
  return (
    /^(call[-_]?|tool[-_])[a-z0-9_-]+$/i.test(text) ||
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(text)
  );
}

function shortPath(path: string): string {
  if (/\s/.test(path)) return path;
  const parts = path.split(/[/\\]/).filter(Boolean);
  if (parts.length <= 2) return parts.join("/") || path;
  return parts.slice(-2).join("/");
}

function coerceMaybeString(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  return stringField(rec, key);
}

function stringField(
  rec: Record<string, unknown>,
  key: string,
): string | undefined {
  const value = rec[key];
  return typeof value === "string" && value.trim() ? value : undefined;
}

function numberField(
  rec: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = rec[key];
  return typeof value === "number" && Number.isFinite(value)
    ? value
    : undefined;
}

function nonNegativeNumberField(
  rec: Record<string, unknown>,
  key: string,
): number | undefined {
  const value = numberField(rec, key);
  return value != null && value >= 0 ? value : undefined;
}

function usdCostAmount(value: unknown): number | undefined {
  const cost = asRecord(value);
  if (!cost) return undefined;
  const currency = stringField(cost, "currency");
  if (currency?.trim().toUpperCase() !== "USD") return undefined;
  return nonNegativeNumberField(cost, "amount");
}

function handleUsageUpdate(
  live: Live,
  update: Record<string, unknown>,
  emit: (event: HarnessEvent) => void,
): void {
  const used = nonNegativeNumberField(update, "used");
  const window =
    nonNegativeNumberField(update, "size") ??
    nonNegativeNumberField(update, "window") ??
    nonNegativeNumberField(update, "contextWindow") ??
    nonNegativeNumberField(update, "context_window");
  if (used != null || window != null) {
    emit({
      type: "context",
      ...(used != null ? { used } : {}),
      ...(window != null ? { window } : {}),
    });
  }
  const amountUsd = usdCostAmount(update.cost);
  if (amountUsd != null) {
    if (live.lastCostUsd == null) {
      // First reading after a resume only sets the baseline.
      live.lastCostUsd = amountUsd;
      return;
    }
    const delta = Math.max(0, amountUsd - live.lastCostUsd);
    // An older, lower snapshot never lowers what was already credited.
    live.lastCostUsd = Math.max(live.lastCostUsd, amountUsd);
    if (live.promptActive) {
      // An unchanged snapshot is no report: the result's own cost still counts.
      if (delta > 0) live.turnCostUsd = (live.turnCostUsd ?? 0) + delta;
    } else if (delta > 0) {
      emit({ type: "turn.metrics", costUsd: delta, lateCost: true });
    }
  }
}

function cursorTurnMetricsFromResult(
  result: unknown,
  turnCostUsd: number | undefined,
): TurnMetrics | null {
  const rec = asRecord(result);
  const usage =
    asRecord(rec?.usage) ??
    asRecord(rec?.tokenUsage) ??
    asRecord(rec?.token_usage);
  const inputTokens = usage
    ? (nonNegativeNumberField(usage, "inputTokens") ??
      nonNegativeNumberField(usage, "input_tokens"))
    : undefined;
  const rawOutputTokens = usage
    ? (nonNegativeNumberField(usage, "outputTokens") ??
      nonNegativeNumberField(usage, "output_tokens"))
    : undefined;
  const thoughtTokens = usage
    ? (nonNegativeNumberField(usage, "thoughtTokens") ??
      nonNegativeNumberField(usage, "thought_tokens"))
    : undefined;
  const outputTokens =
    rawOutputTokens != null || thoughtTokens != null
      ? (rawOutputTokens ?? 0) + (thoughtTokens ?? 0)
      : undefined;
  const cacheReadTokens = usage
    ? (nonNegativeNumberField(usage, "cachedReadTokens") ??
      nonNegativeNumberField(usage, "cacheReadTokens") ??
      nonNegativeNumberField(usage, "cached_read_tokens") ??
      nonNegativeNumberField(usage, "cache_read_input_tokens"))
    : undefined;
  const cacheWriteTokens = usage
    ? (nonNegativeNumberField(usage, "cachedWriteTokens") ??
      nonNegativeNumberField(usage, "cacheWriteTokens") ??
      nonNegativeNumberField(usage, "cached_write_tokens") ??
      nonNegativeNumberField(usage, "cache_creation_input_tokens"))
    : undefined;
  const totalTokens = usage
    ? (nonNegativeNumberField(usage, "totalTokens") ??
      nonNegativeNumberField(usage, "total_tokens"))
    : undefined;
  const hasTokenBreakdown =
    inputTokens != null ||
    outputTokens != null ||
    cacheReadTokens != null ||
    cacheWriteTokens != null;
  const resolvedInput =
    inputTokens ?? (!hasTokenBreakdown ? totalTokens : undefined);
  const cacheReported = cacheReadTokens != null || cacheWriteTokens != null;
  const cacheableInput =
    (resolvedInput ?? 0) + (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0);
  const resultCostUsd =
    turnCostUsd ?? usdCostAmount(usage?.cost) ?? usdCostAmount(rec?.cost);
  const metrics: TurnMetrics = {
    ...(resolvedInput != null ? { inputTokens: resolvedInput } : {}),
    ...(outputTokens != null ? { outputTokens } : {}),
    ...(cacheReadTokens != null ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens != null ? { cacheWriteTokens } : {}),
    ...(cacheReported && cacheableInput > 0
      ? { cacheHitPercent: ((cacheReadTokens ?? 0) / cacheableInput) * 100 }
      : {}),
    ...(resultCostUsd != null ? { costUsd: resultCostUsd } : {}),
  };
  return Object.keys(metrics).length > 0 ? metrics : null;
}

function textFromContent(content: unknown, separator = ""): string {
  if (typeof content === "string") return content;
  const rec = asRecord(content);
  if (rec && typeof rec.text === "string") return rec.text;
  if (rec && rec.content != null) {
    return textFromContent(rec.content, separator);
  }
  if (Array.isArray(content)) {
    return joinContentParts(
      content.map((item) => textFromContent(item, separator)).filter(Boolean),
      separator,
    );
  }
  return "";
}

function joinContentParts(parts: string[], separator: string): string {
  let joined = "";
  for (const part of parts) {
    if (!joined) {
      joined = part;
      continue;
    }
    const boundaryAlreadyPresent =
      !separator || /\s$/.test(joined) || /^\s/.test(part);
    joined += boundaryAlreadyPresent ? part : separator + part;
  }
  return joined;
}

export function __cursorTestReset(): void {
  for (const live of liveByThread.values()) {
    retireCursorSubagentPolling(live);
    if (live.toolEnrichmentTimer) clearTimeout(live.toolEnrichmentTimer);
    live.muteUpdates = true;
  }
  liveByThread.clear();
  resumeByThread.clear();
  cancelledThreads.clear();
  startingByThread.clear();
}

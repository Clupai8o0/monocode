import { TurnNotReadyError } from "../../core/types";
import { habitAppRead } from "../../core/habitAppRead";
import { dangerGuarded } from "../../core/dangerGuard";
import { dangerReason } from "../../../../features/sessions/model/dangerousCommand";
import { readOnlyCommand } from "../../../../features/sessions/model/readOnlyCommand";
import { effortAutoFor } from "../../../../features/sessions/model/effortAuto";
import { report } from "../../../../platform/errors/report";
import { ClaudeControl } from "./claudeControl";
import { ClaudeJobs } from "./claudeJobs";
import {
  claudeSettings,
  claudeRestartReason,
  GUARD_RESTART,
  updateClaudeSettings,
  launchOptions,
  type ClaudeSettings,
} from "./claudeSettings";
import {
  resetClaudeTurn,
  noteClaudeTurnStarted,
  finishActiveTurn,
  failClaudeTurn,
} from "./claudeTurns";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import type {
  RuntimeMode,
  TaskListItem,
  TaskListMeta,
} from "../../../../features/sessions/model/session";
import {
  killChild,
  resolveClaudeBinary,
  pidForSession,
  sessionIdForPid,
  spawnChild,
  unwatchChild,
  watchChild,
  writeChild,
  transferProviderSession,
} from "../../core/child";
import {
  askUserQuestionAllowInput,
  asRecord,
  assistantMessageId,
  assistantTextBlocks,
  assistantThinkingBlocks,
  assistantToolUses,
  contextFromResult,
  contextUsedFromAssistant,
  turnMetricsFromResult,
  buildClaudeSpawnArgs,
  buildClaudeUserMessage,
  buildControlRequest,
  buildControlResponse,
  extractAskUserQuestionTitle,
  extractExitPlanModePlan,
  inputJsonDeltaFromEvent,
  isAgentTaskType,
  isReplayedTaskNotificationResult,
  isSubagentMessage,
  isTerminalAgentTaskStatus,
  isTodoTool,
  applyClaudeTaskTool,
  isUsageLimitResult,
  parseBackgroundTasks,
  parseControlCancelId,
  parseControlRequest,
  parseJsonLine,
  parseTaskNotification,
  parseTaskProgress,
  parseTaskStarted,
  parseTaskUpdated,
  parseToolProgress,
  taskListFromTodos,
  previewFromTool,
  sessionIdFromMessage,
  statusTextFromSystem,
  streamDeltaFromEvent,
  stringField,
  summarizeToolRequest,
  toClaudePermissionResult,
  toolKindFromName,
  toolResultsFromUserMessage,
  toolStartFromEvent,
  toolTitle,
  SEND_USER_FILE_TOOL,
  sentFilesFromTool,
  sentFilesMarkdown,
  type SentFile,
  tryParseJsonRecord,
  turnStatusFromResult,
  usageLimitFromRateLimitEvent,
  type ClaudeControlRequest,
} from "./claudeProtocol";
import { isAgentToolName } from "../../core/preview";
import {
  deleteGeneratedImages,
  readFileBase64,
  saveGeneratedImage,
  type GeneratedImageAsset,
} from "../../../../platform/tauri/fs";
import { resolveWorkspacePath } from "../../../../shared/lib/paths";
import { joinStreamText, snapshotRemainder } from "../../core/streamText";
import {
  questionPromptTitle,
  questionsFromUnknown,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import { sanitizeChecklistOp } from "../../../../features/checklist/model/checklist";
import {
  parsePeerRecord,
  peerBlockText,
  peerSendFromTool,
  PEER_MESSAGE_TYPE,
} from "../../../../features/messages/model/peerMessage";
import {
  messageProject,
  recordPeerReceive,
  recordPeerSend,
} from "../../../../features/messages/model/messageLog";
import {
  initializeVerdict,
  remoteControlLink,
  remoteControlSwitch,
} from "../../../../features/remoteControl/model/remoteControl";
import {
  remoteControlEnded,
  remoteControlUrl,
  remoteControlWanted,
  setRemoteControlState,
} from "../../../../features/remoteControl/model/remoteControlStore";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessEvent,
  HarnessSessionInput,
  SendTurnInput,
  SteerTurnInput,
  ApplySettingsResult,
  ProviderSessionWatcher,
} from "../../core/types";

const CHECKLIST_TOOL_NAME = "mcp__side-checklist__checklist";

/**
 * A PermissionRequest hook can decide before the user touches the prompt; Claude
 * then cancels the control request out from under us. That is not a rejection,
 * so it gets its own outcome instead of being folded into "deny".
 */
type ApprovalOutcome = ApprovalDecision | "cancelled";

type PendingApproval = {
  requestId: string;
  input: Record<string, unknown>;
  resolve: (decision: ApprovalOutcome) => void;
};

type PendingQuestion = {
  requestId: string;
  event: Extract<HarnessEvent, { type: "question.asked" }>;
  resolve: (reply: UserQuestionReply | "cancelled") => void;
};

type InFlightTool = {
  id: string;
  name: string;
  input: Record<string, unknown>;
  partialJson: string;
  title: string;
};

type LiveAgentTask = {
  taskId: string;
  toolUseId?: string;
  description: string;
  backgrounded: boolean;
};

export type Live = {
  habitAppCli?: string;
  alive: boolean;
  settings: ClaudeSettings;
  control: ClaudeControl;
  jobs: ClaudeJobs;
  deferredReason?: string;
  providerEligible: boolean;
  providerTurn?: ProviderSessionWatcher;
  turnEvent?: (event: HarnessEvent) => void;
  sessionEvent: (event: HarnessEvent) => void;
  onTurnResult?: SendTurnInput["onTurnResult"];
  jobEndedSinceResult: boolean;
  lastCostUsd: number;
  cwd: string;
  claudeSessionId: string;
  pendingResume?: { missingMessage: string; missing: boolean };
  providerAccountId?: string;
  runtimeMode: RuntimeMode;
  planning: boolean;
  settingsKey: string;
  onEvent: (event: HarnessEvent) => void;
  approvals: Map<number, PendingApproval>;
  questions: Map<number, PendingQuestion>;
  visibleQuestionId: number | null;
  nextApprovalUiId: number;
  nextControlId: number;
  toolsByIndex: Map<number, InFlightTool>;
  toolsById: Map<string, InFlightTool>;
  agentTasks: Map<string, LiveAgentTask>;
  /** TaskCreate/TaskUpdate items, keyed by Claude's task id. */
  claudeTasks: Map<string, TaskListItem>;
  turnResultSeen: boolean;
  /** Latest `rate_limit_event` refused requests; reported when the turn ends. */
  usageLimit: { resetsAt?: number } | null;
  cancelled: boolean;
  muteUpdates: boolean;
  turnDone: (() => void) | null;
  turnFailed: ((error: Error) => void) | null;
  activeTurn: boolean;
  emittedAssistant: string;
  emittedReasoning: string;
  pendingAssistantBoundary: boolean;
  /**
   * What the process sent while a picture the agent sent was still being
   * copied into the chat, kept in order. Null when nothing is being copied.
   */
  held: Array<() => void> | null;
  /** The copies still running, one after another. */
  sentImages: Promise<void> | null;
  manualCompaction: boolean;
  compactionConfirmed: boolean;
};

type Resume = {
  sessionId: string;
  cwd: string;
  providerAccountId?: string;
};

const liveByThread = new Map<string, Live>();
const watchers = new Map<string, ProviderSessionWatcher>();
const settingsTails = new Map<string, Promise<unknown>>();
const turnTails = new Map<string, Promise<void>>();
const resumeByThread = new Map<string, Resume>();
/**
 * Claude task lists outlive a Live: a restart that resumes the conversation
 * keeps its task ids, so later TaskUpdate calls must find earlier tasks. Task
 * ids belong to one Claude conversation, so each map records which one.
 */
const tasksByThread = new Map<
  string,
  { providerSessionId: string; tasks: Map<string, TaskListItem> }
>();
/** Task-list block key for TaskCreate/TaskUpdate items. */
const CLAUDE_TASKS_KEY = "claude-tasks";
const cancelledThreads = new Set<string>();

let resolveClaudeBinaryImpl: () => Promise<{ path: string }> =
  resolveClaudeBinary;

/** Test seam. */
export function setClaudeBinaryResolver(
  fn: () => Promise<{ path: string }>,
): void {
  resolveClaudeBinaryImpl = fn;
}

export function sendClaudeTurn(input: SendTurnInput): Promise<void> {
  return queueClaudeTurn(input, (live) => runTurn(live, input));
}

export function compactClaudeContext(
  input: CompactContextInput,
): Promise<void> {
  return queueClaudeTurn(input, async (live) => {
    live.manualCompaction = true;
    live.compactionConfirmed = false;
    try {
      await runTurn(live, {
        ...input,
        modelSettings: undefined,
        text: "/compact",
        attachments: [],
      });
      if (!live.compactionConfirmed && !live.cancelled) {
        throw new Error("Claude Code did not confirm context compaction");
      }
    } finally {
      live.manualCompaction = false;
    }
  });
}

function queueClaudeTurn(
  input: HarnessSessionInput,
  operation: (live: Live) => Promise<void>,
): Promise<void> {
  const start = async () => {
    try {
      const { work } = await serializeSettings(input.sessionId, async () => {
        const before = liveByThread.get(input.sessionId);
        const live = await ensureLive(input);
        // A cancel that arrived while this turn was starting Claude must still stop the turn.
        if (
          cancelledThreads.delete(input.sessionId) ||
          (live !== before && live.cancelled)
        ) {
          return { work: Promise.resolve() };
        }
        live.sessionEvent = input.onEvent;
        live.cancelled = false;
        live.muteUpdates = false;
        // Register turn ownership before releasing the settings lock. A restart
        // must never swap the child between ensureLive and the first user write.
        return {
          work: operation(live).catch((error: unknown) => {
            if (live.cancelled) {
              return;
            }
            throw error;
          }),
        };
      });
      await work;
    } catch (error) {
      cancelledThreads.delete(input.sessionId);
      throw error;
    }
  };
  const previous = turnTails.get(input.sessionId);
  const current = previous ? previous.then(start) : start();
  const settled = current.then(
    () => undefined,
    () => undefined,
  );
  turnTails.set(input.sessionId, settled);
  void settled.then(() => {
    if (turnTails.get(input.sessionId) === settled) {
      turnTails.delete(input.sessionId);
    }
  });
  return current;
}

export async function steerClaudeTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live?.alive || !live.activeTurn)
    throw new TurnNotReadyError("No active turn to steer");

  const message = buildClaudeUserMessage({
    text: input.text,
    attachments: input.attachments,
    effort: input.modelSettings?.effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;

  await writeJson(input.sessionId, message);
}

export function respondClaudeApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (!pending) return;
  pending.resolve(decision);
}

export function respondClaudeQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
): void {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!pending) return;
  pending.resolve(reply);
}

export async function cancelClaudeTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  for (const [, pending] of live.approvals) pending.resolve("deny");
  live.approvals.clear();
  for (const [, pending] of live.questions)
    pending.resolve({ kind: "skipped" });
  live.questions.clear();
  await writeJson(
    sessionId,
    buildControlRequest(nextControlId(live), { subtype: "interrupt" }),
  ).catch((error: unknown) => {
    report(error, "claude.control");
    throw error;
  });
}

export async function stopClaudeSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  remoteControlEnded(sessionId);
  if (live) {
    live.alive = false;
    live.control.close();
    live.jobs.clear();
    live.muteUpdates = true;
    for (const [, pending] of live.approvals) pending.resolve("deny");
    live.approvals.clear();
    for (const [, pending] of live.questions)
      pending.resolve({ kind: "skipped" });
    live.questions.clear();
    finishActiveTurn(live, { status: "interrupted" });
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch((error: unknown) => {
    report(error, "claude.stop");
  });
}

export async function forgetClaudeSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  tasksByThread.delete(sessionId);
  await stopClaudeSession(sessionId);
}

/**
 * Turn Remote Control on or off for a running session. False when its
 * Claude isn't running yet; a wish saved with `setRemoteControlWanted` then
 * starts it with the session.
 */
export function setClaudeRemoteControl(
  sessionId: string,
  enabled: boolean,
): boolean {
  const live = liveByThread.get(sessionId);
  if (!live) return false;
  void sendRemoteControl(sessionId, live, enabled);
  return true;
}

function noteRemoteControlReply(
  sessionId: string,
  enabled: boolean,
  reply: Record<string, unknown>,
): void {
  const url = remoteControlLink(reply);
  if (enabled) {
    setRemoteControlState(sessionId, { status: "on", url });
    return;
  }
  setRemoteControlState(sessionId, { status: "off" });
}

function noteRemoteControlError(
  sessionId: string,
  enabled: boolean,
  error: string,
): void {
  if (!enabled) {
    setRemoteControlState(sessionId, {
      status: "on",
      url: remoteControlUrl(sessionId),
      error,
    });
    return;
  }
  setRemoteControlState(sessionId, { status: "failed", error });
}

function sendRemoteControl(
  sessionId: string,
  live: Live,
  enabled: boolean,
): void {
  setRemoteControlState(
    sessionId,
    enabled
      ? { status: "starting" }
      : { status: "stopping", url: remoteControlUrl(sessionId) },
  );
  void live.control
    .request(remoteControlSwitch(enabled))
    .then((reply) => {
      if (liveByThread.get(sessionId) !== live) return;
      noteRemoteControlReply(sessionId, enabled, reply);
    })
    .catch((error: unknown) => {
      if (liveByThread.get(sessionId) !== live) return;
      const message =
        error instanceof Error ? error.message : String(error);
      noteRemoteControlError(sessionId, enabled, message);
    });
}

function startRemoteControlAfterInit(
  sessionId: string,
  live: Live,
  initReply: Record<string, unknown>,
): void {
  const verdict = initializeVerdict(initReply);
  const wanted = remoteControlWanted(sessionId);
  if (wanted === true && verdict?.available === false) {
    setRemoteControlState(sessionId, {
      status: "failed",
      error: "Remote Control is not available for this Claude.",
    });
    return;
  }
  // The user's explicit choice is tried unless Claude says it is unavailable;
  // without one, follow Claude's own auto-enable.
  if (wanted !== true && (!verdict?.available || !verdict.auto)) {
    return;
  }
  if (wanted === false) {
    return;
  }
  sendRemoteControl(sessionId, live, true);
}

export function watchClaudeSession(
  sessionId: string,
  watcher: ProviderSessionWatcher,
): () => void {
  watchers.set(sessionId, watcher);
  watcher.jobs(liveByThread.get(sessionId)?.jobs.snapshot() ?? []);
  return () => {
    if (watchers.get(sessionId) === watcher) {
      watchers.delete(sessionId);
    }
  };
}

export async function stopClaudeJob(
  sessionId: string,
  jobId: string,
): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live?.alive) {
    return;
  }
  await live.control.request({ subtype: "stop_task", task_id: jobId });
}

export function hasClaudeLiveWork(sessionId: string): boolean {
  const live = liveByThread.get(sessionId);
  return !!live?.alive && (live.activeTurn || live.jobs.size > 0);
}

export function applyClaudeSettings(
  input: HarnessSessionInput,
): Promise<ApplySettingsResult> {
  return serializeSettings(input.sessionId, async () => {
    const live = liveByThread.get(input.sessionId);
    if (!live?.alive) {
      return { status: "applied" };
    }
    // A change made between sends keeps a running plan turn in plan mode;
    // the next send says again whether it plans.
    const planning =
      input.intent === undefined && live.planning && live.activeTurn;
    return applyLiveSettings(planning ? { ...input, intent: "plan" } : input, live);
  });
}

function serializeSettings<T>(
  sessionId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const pending = (settingsTails.get(sessionId) ?? Promise.resolve())
    .catch(() => undefined)
    .then(operation);
  const settled = pending.then(
    () => undefined,
    () => undefined,
  );
  settingsTails.set(sessionId, settled);
  void settled.then(() => {
    if (settingsTails.get(sessionId) === settled) {
      settingsTails.delete(sessionId);
    }
  });
  return pending;
}

async function applyLiveSettings(
  input: HarnessSessionInput,
  live: Live,
): Promise<ApplySettingsResult> {
  const next = claudeSettings(input);
  const restart = claudeRestartReason(live.settings, next);
  if (restart) {
    if (live.jobs.size > 0 || live.activeTurn) {
      const reason =
        live.jobs.size > 0
          ? `${restart} waits for ${live.jobs.size} background job(s)`
          : `${restart} waits for the active turn`;
      if (live.deferredReason !== reason) {
        live.deferredReason = reason;
        input.onEvent({ type: "status", text: reason });
      }
      // A change of access never waits: the mode applies now, and only the
      // guard's launch rules wait for the restart. Until then a session that
      // lost the guard is asked about every command, never fewer.
      if (restart === GUARD_RESTART) {
        await updateClaudeSettings(live.settings, next, live.control);
        live.runtimeMode = input.runtimeMode;
        live.planning = input.intent === "plan";
      }
      return { status: "deferred", reason };
    }
    await spawnLive(input);
  } else {
    await updateClaudeSettings(live.settings, next, live.control);
    live.settingsKey = JSON.stringify(next);
    live.runtimeMode = input.runtimeMode;
    live.planning = input.intent === "plan";
    live.deferredReason = undefined;
  }
  return { status: "applied" };
}

export function bindClaudeSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  const sessionId = providerSessionId.trim();
  if (!threadId || !sessionId || !cwd.trim()) return;
  resumeByThread.set(threadId, { sessionId, cwd, providerAccountId });
  // Task ids from another conversation mean nothing in this one.
  if (tasksByThread.get(threadId)?.providerSessionId !== sessionId) {
    tasksByThread.delete(threadId);
  }
}

/**
 * Seed the task map from a restored session's persisted panel. After an app
 * restart only the transcript survives, and a resumed conversation still
 * refers to its earlier task ids.
 */
export function restoreClaudeTaskLists(
  threadId: string,
  lists: TaskListMeta[],
): void {
  if (!threadId || tasksByThread.has(threadId)) return;
  // Only a list produced by the conversation bound to this thread applies.
  const providerSessionId = resumeByThread.get(threadId)?.sessionId;
  if (!providerSessionId) return;
  let items: TaskListItem[] = [];
  for (const entry of lists) {
    if (entry.key !== CLAUDE_TASKS_KEY) continue;
    if (entry.providerSessionId !== providerSessionId) continue;
    items = entry.items.filter((item) => item.id);
  }
  if (items.length === 0) return;
  tasksByThread.set(threadId, {
    providerSessionId,
    tasks: new Map(items.map((item) => [item.id!, { ...item }])),
  });
}

async function ensureLive(input: HarnessSessionInput): Promise<Live> {
  const existing = liveByThread.get(input.sessionId);
  if (!existing?.alive) {
    return spawnLive(input);
  }
  await applyLiveSettings(input, existing);
  const live = liveByThread.get(input.sessionId)!;
  live.sessionEvent = input.onEvent;
  return live;
}

async function spawnLive(input: HarnessSessionInput): Promise<Live> {
  const existing = liveByThread.get(input.sessionId);
  if (existing) {
    if (existing.cwd !== input.cwd) {
      resumeByThread.delete(input.sessionId);
    }
    await stopClaudeSession(input.sessionId);
    if (existing.cwd === input.cwd) {
      if (
        !sameProviderAccountId(
          existing.providerAccountId,
          input.providerAccountId,
        )
      ) {
        // Accounts have separate config directories. Copy the closed transcript
        // before asking the new account to resume this conversation.
        await transferProviderSession(
          "claude",
          existing.providerAccountId,
          input.providerAccountId,
          existing.claudeSessionId,
        );
      }
      resumeByThread.set(input.sessionId, {
        sessionId: existing.claudeSessionId,
        cwd: existing.cwd,
        providerAccountId: input.providerAccountId,
      });
    }
  }

  let resume = resumeByThread.get(input.sessionId);
  if (
    resume &&
    resume.cwd === input.cwd &&
    resume.providerAccountId !== undefined &&
    !sameProviderAccountId(resume.providerAccountId, input.providerAccountId)
  ) {
    await transferProviderSession(
      "claude",
      resume.providerAccountId,
      input.providerAccountId,
      resume.sessionId,
    );
    resume = {
      ...resume,
      providerAccountId: input.providerAccountId ?? "default",
    };
    resumeByThread.set(input.sessionId, resume);
  }
  const canResume =
    resume != null &&
    resume.cwd === input.cwd &&
    sameProviderAccountId(resume.providerAccountId, input.providerAccountId);
  if (
    resume &&
    (resume.cwd !== input.cwd ||
      !sameProviderAccountId(resume.providerAccountId, input.providerAccountId))
  ) {
    resumeByThread.delete(input.sessionId);
  }
  const { path } = await resolveClaudeBinaryImpl();
  return startClaudeProcess(input, path, canResume ? resume?.sessionId : undefined);
}

async function startClaudeProcess(
  input: HarnessSessionInput,
  path: string,
  resumeId?: string,
): Promise<Live> {
  const liveRef: { current: Live | null } = { current: null };
  const claudeSessionId = resumeId ?? crypto.randomUUID();
  const retained = tasksByThread.get(input.sessionId);
  const claudeTasks =
    retained?.providerSessionId === claudeSessionId
      ? retained.tasks
      : new Map<string, TaskListItem>();
  tasksByThread.set(input.sessionId, {
    providerSessionId: claudeSessionId,
    tasks: claudeTasks,
  });
  const launch = launchOptions(input, resumeId, claudeSessionId);

  const live: Live = {
    alive: true,
    settings: claudeSettings(input),
    control: new ClaudeControl(
      () => nextControlId(live),
      (frame) => writeJson(input.sessionId, frame),
    ),
    jobs: new ClaudeJobs(
      (jobs) => watchers.get(input.sessionId)?.jobs(jobs),
      () => {
        live.jobEndedSinceResult = true;
      },
    ),
    providerEligible: false,
    jobEndedSinceResult: false,
    lastCostUsd: 0,
    cwd: input.cwd,
    claudeSessionId,
    pendingResume: resumeId
      ? {
          missingMessage: `No conversation found with session ID: ${claudeSessionId}`,
          missing: false,
        }
      : undefined,
    providerAccountId: input.providerAccountId,
    runtimeMode: input.runtimeMode,
    planning: input.intent === "plan",
    settingsKey: settingsKeyFor(input),
    sessionEvent: input.onEvent,
    onEvent: (event) => {
      if (live.muteUpdates) {
        return;
      }
      if (live.activeTurn) {
        live.turnEvent?.(event);
      } else {
        live.sessionEvent(event);
      }
    },
    approvals: new Map(),
    questions: new Map(),
    visibleQuestionId: null,
    nextApprovalUiId: 1,
    nextControlId: 1,
    toolsByIndex: new Map(),
    toolsById: new Map(),
    agentTasks: new Map(),
    claudeTasks,
    turnResultSeen: false,
    usageLimit: null,
    cancelled: false,
    muteUpdates: false,
    turnDone: null,
    turnFailed: null,
    activeTurn: false,
    emittedAssistant: "",
    emittedReasoning: "",
    pendingAssistantBoundary: false,
    held: null,
    sentImages: null,
    manualCompaction: false,
    compactionConfirmed: false,
  };
  liveRef.current = live;

  watchChild(
    input.sessionId,
    (line) => {
      const current = liveRef.current;
      if (!current) return;
      if (current.held) {
        current.held.push(() => handleLine(input.sessionId, current, line));
        return;
      }
      handleLine(input.sessionId, current, line);
    },
    (code) => {
      const current = liveRef.current;
      const ended = () => {
        const other = liveByThread.get(input.sessionId);
        if (other === current) {
          liveByThread.delete(input.sessionId);
        }
        // An exit that waited may find the chat already running again.
        if (!other || other === current) {
          remoteControlEnded(input.sessionId);
        }
        if (!current?.muteUpdates && !current?.pendingResume?.missing) {
          (current?.onEvent ?? input.onEvent)({ type: "session.ended", code });
        }
        if (current) {
          current.alive = false;
          current.control.close();
          current.jobs.clear();
          failClaudeTurn(current, new Error("Claude Code exited"));
        }
        if (current) {
          current.turnDone = null;
          current.turnFailed = null;
        }
      };
      // The exit waits its turn too, behind the lines that came before it.
      if (current?.held) {
        current.held.push(ended);
      } else {
        ended();
      }
    },
    (line) => {
      if (live.pendingResume && line.trim() === live.pendingResume.missingMessage) {
        live.pendingResume.missing = true;
      }
    },
  );

  try {
    await spawnChild(
      input.sessionId,
      path,
      buildClaudeSpawnArgs(launch),
      input.cwd,
      { provider: "claude", id: input.providerAccountId ?? "default" },
      "claude",
      undefined,
      undefined,
      effortAutoFor(input.sessionId, input.ephemeral),
    );
  } catch (error) {
    live.alive = false;
    live.control.close();
    unwatchChild(input.sessionId);
    throw error;
  }

  liveByThread.set(input.sessionId, live);
  resumeByThread.set(input.sessionId, {
    sessionId: claudeSessionId,
    cwd: input.cwd,
    providerAccountId: input.providerAccountId ?? "default",
  });

  try {
    const initReply = await live.control.request({ subtype: "initialize" });
    live.pendingResume = undefined;
    startRemoteControlAfterInit(input.sessionId, live, initReply);
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: live.claudeSessionId,
    });
    live.onEvent({ type: "session.started" });
    return live;
  } catch (error) {
    // Claude rejects a missing transcript before initialize, so the queued
    // turn has not been written yet. A fresh spawn has no resume to retry.
    if (live.pendingResume?.missing && !live.cancelled && !live.muteUpdates) {
      // Forget stops the child and clears any cancellation queued before spawn.
      const cancelled = cancelledThreads.has(input.sessionId);
      await forgetClaudeSession(input.sessionId);
      if (cancelled) cancelledThreads.add(input.sessionId);
      input.onEvent({
        type: "status",
        text: "The earlier conversation is no longer available, so this continues in a new one.",
      });
      return startClaudeProcess(input, path);
    }
    await stopClaudeSession(input.sessionId);
    throw error;
  }
}

async function runTurn(live: Live, input: SendTurnInput): Promise<void> {
  const effort = input.modelSettings?.effort;
  const message = buildClaudeUserMessage({
    text: input.text,
    attachments: input.attachments,
    effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;

  const joiningProvider = live.activeTurn;
  if (!joiningProvider) {
    resetClaudeTurn(live);
    live.habitAppCli = input.habitAppCli;
    live.turnEvent = input.onEvent;
  }
  live.onTurnResult = input.onTurnResult;
  live.providerEligible = true;

  const turnPromise = new Promise<void>((resolve, reject) => {
    live.turnDone = resolve;
    live.turnFailed = reject;
  });
  live.activeTurn = true;

  try {
    await writeJson(input.sessionId, message);
    input.onAccepted?.();
    await turnPromise;
  } catch (error) {
    input.onEvent({
      type: "session.error",
      message: error instanceof Error ? error.message : String(error),
    });
    if (!joiningProvider) {
      finishActiveTurn(live, {
        status: "failed",
        error: error instanceof Error ? error.message : String(error),
      });
    }
    live.onTurnResult = undefined;
    throw error;
  } finally {
    live.turnDone = null;
    live.turnFailed = null;
  }
}

function handleLine(sessionId: string, live: Live, line: string): void {
  const rec = parseJsonLine(line);
  if (!rec) return;

  const type = stringField(rec, "type");
  if (type === "keep_alive") return;

  // stderr and stdout travel separately. A zero-turn failure alone could be auth.
  if (
    live.pendingResume &&
    type === "result" &&
    rec.subtype === "error_during_execution" &&
    rec.is_error === true &&
    rec.num_turns === 0 &&
    Array.isArray(rec.errors) &&
    rec.errors.includes(live.pendingResume.missingMessage)
  ) {
    live.pendingResume.missing = true;
    return;
  }

  const cancelId = parseControlCancelId(rec);
  if (cancelId) {
    for (const [uiId, pending] of live.approvals) {
      if (pending.requestId === cancelId) {
        pending.resolve("cancelled");
        live.approvals.delete(uiId);
      }
    }
    for (const [uiId, pending] of live.questions) {
      if (pending.requestId === cancelId) {
        pending.resolve("cancelled");
        live.questions.delete(uiId);
      }
    }
    return;
  }

  const control = parseControlRequest(rec);
  if (control) {
    const turn = live.turnDone;
    void handleControlRequest(sessionId, live, control).catch(
      (error: unknown) => {
        if (live.muteUpdates || live.turnDone !== turn) return;
        const failure =
          error instanceof Error ? error : new Error(String(error));
        if (live.turnFailed) {
          live.turnFailed(failure);
        } else {
          live.onEvent({ type: "session.error", message: failure.message });
        }
      },
    );
    return;
  }

  if (live.muteUpdates) return;

  const sessionIdFromLine = sessionIdFromMessage(rec);
  if (sessionIdFromLine && sessionIdFromLine !== live.claudeSessionId) {
    live.claudeSessionId = sessionIdFromLine;
    // A different conversation starts with its own task ids.
    live.claudeTasks = new Map();
    tasksByThread.set(sessionId, {
      providerSessionId: sessionIdFromLine,
      tasks: live.claudeTasks,
    });
    resumeByThread.set(sessionId, {
      sessionId: sessionIdFromLine,
      cwd: live.cwd,
      providerAccountId: live.providerAccountId ?? "default",
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: sessionIdFromLine,
    });
  }

  if (type === "control_response") {
    live.control.receive(rec);
    return;
  }

  if (live.manualCompaction && type !== "system" && type !== "result") {
    return;
  }

  live.jobs.handle(rec);
  if (type === "user" && notePeerTraffic(sessionId, live, rec)) return;
  if (
    !live.activeTurn &&
    (type === "stream_event" ||
      type === "assistant" ||
      (type === "system" && stringField(rec, "subtype") === "init")) &&
    !isSubagentMessage(rec)
  ) {
    noteClaudeTurnStarted(live, watchers.get(sessionId));
  }
  if (!live.activeTurn) {
    // Keep the cost baseline accurate even for unobserved/replayed idle output.
    if (
      type === "result" &&
      !isSubagentMessage(rec) &&
      !isReplayedTaskNotificationResult(rec) &&
      typeof rec.total_cost_usd === "number" &&
      Number.isFinite(rec.total_cost_usd)
    ) {
      live.lastCostUsd = rec.total_cost_usd;
    }
    return;
  }
  if (handleAgentLifecycle(live, rec)) return;
  if (type === "tool_progress") {
    handleToolProgress(live, rec);
    return;
  }
  if (type === "stream_event") {
    if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
    handleStreamEvent(live, rec);
    return;
  }
  if (type === "assistant") {
    if (!isSubagentMessage(rec)) noteClaudeTurnStarted(live);
    handleAssistant(live, rec);
    return;
  }
  if (type === "user") {
    handleUser(live, rec);
    return;
  }
  if (type === "result") {
    handleResult(live, rec);
    return;
  }
  if (type === "rate_limit_event") {
    live.usageLimit = usageLimitFromRateLimitEvent(rec);
    return;
  }
  if (type === "system") {
    const text = statusTextFromSystem(rec);
    if (text) {
      if ((stringField(rec, "subtype") ?? "").startsWith("compact")) {
        live.compactionConfirmed = true;
      }
      live.onEvent({ type: "status", text });
    }
  }
}

/**
 * A message another Claude Code session sent (SendMessage) arrives as a hidden
 * user record, often while this session is idle; Claude answers it on its own.
 * Show it as a card and log it. Results of this session's own SendMessage
 * calls are logged too. True when the record was a received message.
 */
function notePeerTraffic(
  sessionId: string,
  live: Live,
  rec: Record<string, unknown>,
): boolean
{
  if (isSubagentMessage(rec)) {
    return false;
  }
  // Only Claude's own delivery counts: a prompt that quotes the tag is not one.
  const arrival =
    rec.origin != null || rec.isMeta === true ? parsePeerRecord(rec) : null;
  if (arrival) {
    const at = Date.now();
    const fromSessionId =
      arrival.pid !== undefined ? sessionIdForPid(arrival.pid) : undefined;
    if (!live.activeTurn) {
      noteClaudeTurnStarted(live, watchers.get(sessionId));
    }
    // A turn Claude starts with no watcher has nowhere to send events; the
    // card still belongs in the chat.
    const emit = live.activeTurn && live.turnEvent ? live.onEvent : live.sessionEvent;
    emit({
      type: "interjection",
      customType: PEER_MESSAGE_TYPE,
      text: peerBlockText({
        name: arrival.name,
        ...(fromSessionId && fromSessionId !== sessionId ? { fromSessionId } : {}),
        at,
        body: arrival.body,
      }),
    });
    try {
      recordPeerReceive({
        to: { sessionId, cwd: messageProject(sessionId, live.cwd) },
        fromName: arrival.name,
        ...(fromSessionId && fromSessionId !== sessionId ? { fromSessionId } : {}),
        fromPid: arrival.pid,
        body: arrival.body,
        at,
      });
    } catch {
      // The log is a convenience; the card above already shows the message.
    }
    // Anything else in the record still goes through the normal path.
    return toolResultsFromUserMessage(rec).length === 0;
  }
  for (const result of toolResultsFromUserMessage(rec)) {
    const tool = live.toolsById.get(result.toolUseId);
    if (!tool) {
      continue;
    }
    const send = peerSendFromTool(tool.name, tool.input, result.text, result.isError);
    if (!send) {
      continue;
    }
    const toPid = /^uds:.*\/(\d+)\.sock$/.exec(send.to)?.[1];
    try {
      recordPeerSend({
        from: { sessionId, cwd: messageProject(sessionId, live.cwd), pid: pidForSession(sessionId) },
        toName: send.to,
        toSessionId: toPid ? sessionIdForPid(Number(toPid)) : undefined,
        body: send.body,
        ok: send.ok,
        ...(send.error ? { error: send.error } : {}),
      });
    } catch {
      // Logging never gets in the way of the turn.
    }
  }
  return false;
}

function handleStreamEvent(live: Live, rec: Record<string, unknown>): void {
  const subagent = isSubagentMessage(rec);
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (subagent) return;
    if (delta.kind === "assistant") {
      closePendingAssistantMessage(live);
      live.emittedAssistant = joinStreamText(live.emittedAssistant, delta.text);
      live.onEvent({ type: "message.delta", text: delta.text });
    } else {
      live.emittedReasoning = joinStreamText(live.emittedReasoning, delta.text);
      live.onEvent({ type: "reasoning.delta", text: delta.text });
    }
    return;
  }

  const started = toolStartFromEvent(rec);
  if (started) {
    if (subagent) {
      noteSubagentTool(live, rec, started.id, started.name, started.input);
      return;
    }
    const tool: InFlightTool = {
      id: started.id,
      name: started.name,
      input: started.input,
      partialJson: "",
      title: toolTitle(started.name, started.input),
    };
    if (started.index >= 0) live.toolsByIndex.set(started.index, tool);
    live.toolsById.set(started.id, tool);
    live.onEvent({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
        ? { agentModel: stringField(tool.input, "model") }
        : {}),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
    });
    emitTaskListIfNeeded(live, tool.name, tool.input);
    return;
  }

  const jsonDelta = inputJsonDeltaFromEvent(rec);
  if (jsonDelta) {
    if (subagent) return;
    const tool = live.toolsByIndex.get(jsonDelta.index);
    if (!tool) return;
    tool.partialJson += jsonDelta.partial;
    const parsed = tryParseJsonRecord(tool.partialJson);
    if (!parsed) return;
    tool.input = parsed;
    tool.title = toolTitle(tool.name, parsed);
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
        ? { agentModel: stringField(tool.input, "model") }
        : {}),
      status: "pending",
      detail: summarizeToolRequest(tool.name, parsed),
      preview: previewFromTool(tool.name, parsed),
    });
    emitTaskListIfNeeded(live, tool.name, parsed);
    return;
  }
}

function handleAssistant(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentNarration(live, rec);
    for (const use of assistantToolUses(rec)) {
      noteSubagentTool(live, rec, use.id, use.name, use.input);
    }
    return;
  }

  const used = contextUsedFromAssistant(rec);
  if (used !== undefined) live.onEvent({ type: "context", used });

  const snapshot = assistantTextBlocks(rec).join("");
  if (snapshot) closePendingAssistantMessage(live);
  const extra = snapshotRemainder(live.emittedAssistant, snapshot);
  if (extra) {
    live.emittedAssistant = joinStreamText(live.emittedAssistant, extra);
    live.onEvent({ type: "message.delta", text: extra });
  }

  for (const use of assistantToolUses(rec)) {
    const streamed = live.toolsById.get(use.id);
    if (streamed) {
      // content_block_start often has an empty input. The input JSON delta may
      // never form a parseable object before the complete assistant snapshot.
      // Reconcile that snapshot instead of leaving the tool labelled "Shell".
      if (JSON.stringify(streamed.input) !== JSON.stringify(use.input)) {
        streamed.input = use.input;
        streamed.title = toolTitle(use.name, use.input);
        live.onEvent({
          type: "tool.updated",
          callId: streamed.id,
          title: streamed.title,
          kind: toolKindFromName(streamed.name),
          ...(isAgentToolName(streamed.name) && stringField(use.input, "model")
            ? { agentModel: stringField(use.input, "model") }
            : {}),
          status: isAgentToolName(streamed.name) ? "in_progress" : "pending",
          preview: previewFromTool(streamed.name, use.input),
        });
        emitTaskListIfNeeded(live, streamed.name, use.input);
      }
      if (use.name === "ExitPlanMode") {
        const plan = extractExitPlanModePlan(use.input);
        if (plan) live.onEvent({ type: "plan", text: plan });
      }
      continue;
    }
    const tool: InFlightTool = {
      id: use.id,
      name: use.name,
      input: use.input,
      partialJson: "",
      title: toolTitle(use.name, use.input),
    };
    live.toolsById.set(use.id, tool);
    live.onEvent({
      type: "tool.started",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      ...(isAgentToolName(tool.name) && stringField(tool.input, "model")
        ? { agentModel: stringField(tool.input, "model") }
        : {}),
      status: isAgentToolName(tool.name) ? "in_progress" : "pending",
      preview: previewFromTool(tool.name, tool.input),
    });
    if (use.name === "ExitPlanMode") {
      const plan = extractExitPlanModePlan(use.input);
      if (plan) live.onEvent({ type: "plan", text: plan });
    }
    emitTaskListIfNeeded(live, tool.name, tool.input);
  }

  // Each assistant record is one Claude message. Close its UI block at the
  // next message boundary or the main-thread result.
  live.pendingAssistantBoundary = !!(snapshot || live.emittedAssistant);
  live.emittedAssistant = "";
  live.emittedReasoning = "";
}

function closePendingAssistantMessage(live: Live): void {
  if (!live.pendingAssistantBoundary) return;
  live.pendingAssistantBoundary = false;
  live.onEvent({ type: "message.completed" });
}

function handleUser(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) {
    noteSubagentResults(live, rec);
    return;
  }
  for (const result of toolResultsFromUserMessage(rec)) {
    const tool = live.toolsById.get(result.toolUseId);
    if (!tool) continue;
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      status: result.isError ? "failed" : "completed",
      detail: result.text || undefined,
      preview: previewFromTool(tool.name, tool.input, result.text),
    });
    if (
      !result.isError &&
      applyClaudeTaskTool(live.claudeTasks, tool.name, tool.input, result.text)
    ) {
      live.onEvent({
        type: "tasks.updated",
        key: CLAUDE_TASKS_KEY,
        // The map is the source of truth, so a TaskUpdate subject is a rename.
        authoritative: true,
        providerSessionId: live.claudeSessionId,
        items: [...live.claudeTasks.values()],
      });
    }
    // What a subagent hands back is the last thing it said, so it closes out
    // that agent's own trail rather than sitting on the parent row as detail.
    if (isAgentToolName(tool.name) && result.text.trim() && !result.isError) {
      live.onEvent({
        type: "agent.step",
        callId: tool.id,
        stepId: `${tool.id}:report`,
        kind: "message",
        text: result.text,
      });
    }
    if (isAgentToolName(tool.name)) settleInlineAgentTask(live, tool.id);
    if (!result.isError && tool.name === CHECKLIST_TOOL_NAME) {
      const op = sanitizeChecklistOp(tool.input);
      if (op) live.onEvent({ type: "checklist.op", op });
    }
    if (!result.isError && tool.name === SEND_USER_FILE_TOOL) {
      showSentFiles(live, tool);
    }
  }
}

/** How long the process's lines wait on a sent picture before going ahead. */
const SENT_IMAGE_HOLD_MS = 4000;
/** How long one picture may take to copy before it is linked instead. */
const SENT_IMAGE_COPY_MS = 20_000;

/**
 * Files the agent sent with SendUserFile. Claude Code draws them as cards; here
 * the caption and any other file become a message with links, and each picture
 * is copied into the app's image store, so it shows in the chat and stays
 * there after the original is gone.
 *
 * Copying takes a moment, and whatever the agent says next must land below the
 * picture, so the lines that arrive meanwhile wait in `live.held`.
 */
function showSentFiles(live: Live, tool: InFlightTool): void {
  const sent = sentFilesFromTool(tool.input);
  if (!sent) return;
  const note = sentFilesMarkdown(sent.caption, sent.others);
  // Behind an earlier send that is still copying, this one waits whole, so
  // its caption cannot land above that send's picture.
  const before = live.sentImages;
  if (!before) {
    emitSentNote(live, note);
    if (!sent.images.length) return;
  }
  const work = (before ?? Promise.resolve()).then(() => {
    if (before) emitSentNote(live, note);
    return showSentImages(live, tool.id, sent.images, sent.caption);
  });
  live.sentImages = work;
  live.held ??= [];
  const done = () => {
    // A later send queued behind this one holds the lines until it is done.
    if (live.sentImages !== work) return;
    live.sentImages = null;
    releaseHeld(live);
  };
  // A read that hangs, say on a machine that dropped off, must not stall the
  // chat or the sends after it: the lines go ahead, the next send starts
  // fresh, and this picture lands when it is ready.
  const timer = setTimeout(done, SENT_IMAGE_HOLD_MS);
  void work.finally(() => {
    clearTimeout(timer);
    done();
  });
}

async function showSentImages(
  live: Live,
  callId: string,
  images: SentFile[],
  caption: string,
): Promise<void> {
  const failed: SentFile[] = [];
  for (const [index, file] of images.entries()) {
    try {
      const path = resolveWorkspacePath(file.path, live.cwd);
      if (!path) throw new Error(`Cannot find ${file.path}`);
      const asset = await copySentImage(path, file.name);
      if (live.muteUpdates) {
        void deleteGeneratedImages([asset.path]).catch(() => undefined);
        continue;
      }
      live.onEvent({
        type: "image.generated",
        itemId: `${callId}:${index}`,
        path: asset.path,
        name: file.name,
        mimeType: asset.mimeType,
        size: asset.size,
        ...(caption ? { alt: caption } : {}),
      });
    } catch {
      // Too big, gone, or not a picture after all: a link still opens it.
      failed.push(file);
    }
  }
  emitSentNote(live, sentFilesMarkdown("", failed));
}

/**
 * One picture into the image store. A copy that takes too long counts as
 * failed, so the pictures queued behind it are not lost with it.
 */
async function copySentImage(
  path: string,
  name: string,
): Promise<GeneratedImageAsset> {
  const copy = readFileBase64(path).then((data) =>
    saveGeneratedImage({ data, name }),
  );
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Copying ${name} took too long`)),
      SENT_IMAGE_COPY_MS,
    );
  });
  try {
    return await Promise.race([copy, late]);
  } catch (error) {
    // A copy that does finish after all has nothing pointing at it.
    void copy
      .then((asset) => deleteGeneratedImages([asset.path]))
      .catch(() => undefined);
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

function emitSentNote(live: Live, text: string): void {
  if (!text) return;
  // Close what the agent was saying, so a note that lands late, in the middle
  // of a reply, is a message of its own and not glued to the sentence.
  if (live.pendingAssistantBoundary || live.emittedAssistant) {
    live.pendingAssistantBoundary = false;
    live.onEvent({ type: "message.completed" });
  }
  live.onEvent({ type: "message.delta", text });
  live.onEvent({ type: "message.completed" });
}

function releaseHeld(live: Live): void {
  const held = live.held;
  if (!held) return;
  live.held = null;
  while (held.length) {
    held.shift()!();
    if (live.held) {
      // One of those lines sent another picture: the rest wait behind it.
      (live.held as Array<() => void>).push(...held);
      return;
    }
  }
}

/**
 * Inline subagents may finish with only a tool result. Retire their lifecycle
 * entry without waiting for a separate task notification.
 */
function settleInlineAgentTask(live: Live, toolUseId: string): void {
  for (const [taskId, task] of live.agentTasks) {
    if (task.toolUseId === toolUseId && !task.backgrounded) {
      live.agentTasks.delete(taskId);
    }
  }
}

function handleResult(live: Live, rec: Record<string, unknown>): void {
  if (isSubagentMessage(rec)) return;
  if (isReplayedTaskNotificationResult(rec)) {
    // A limit reported for the replay must not carry over to the real turn.
    live.usageLimit = null;
    return;
  }
  // A /compact result reports the summarizer call's usage, not the rebuilt
  // conversation level. The next real turn will provide the fresh reading.
  if (!live.manualCompaction) {
    const context = contextFromResult(rec);
    if (context) live.onEvent({ type: "context", ...context });
  }
  const metrics = turnMetricsFromResult(rec);
  const total = rec.total_cost_usd;
  const hasCost = typeof total === "number" && Number.isFinite(total);
  const costUsd = hasCost ? Math.max(0, total - live.lastCostUsd) : undefined;
  if (hasCost) {
    live.lastCostUsd = total;
  }
  if (metrics || hasCost)
    live.onEvent({
      type: "turn.metrics",
      ...metrics,
      ...(hasCost ? { costUsd } : {}),
    });

  const result = turnStatusFromResult(rec);
  if (result.status === "failed" && result.error && !live.cancelled) {
    live.onEvent({ type: "session.error", message: result.error });
  }
  // A refused window can still fall back to another model, so only a turn
  // that ended in error was stopped by it.
  const turnErrored = rec.is_error === true || result.status === "failed";
  const usageLimit = live.usageLimit ?? (isUsageLimitResult(rec) ? {} : null);
  live.usageLimit = null;
  if (usageLimit && turnErrored && !live.cancelled) {
    live.onEvent({ type: "usage.limited", ...usageLimit });
  }
  live.turnResultSeen = true;
  // The next queued message may be the user's own.
  live.habitAppCli = undefined;
  if (typeof rec.queued_turn_count === "number" && rec.queued_turn_count > 0) {
    return;
  }
  finishActiveTurn(
    live,
    result.status === "failed"
      ? { status: "failed", error: result.error ?? "Claude turn failed." }
      : {
          status: result.status === "cancelled" ? "interrupted" : result.status,
        },
  );
}

async function handleControlRequest(
  sessionId: string,
  live: Live,
  control: ClaudeControlRequest,
): Promise<void> {
  if (control.subtype !== "can_use_tool" && control.subtype !== "permission") {
    await writeJson(sessionId, buildControlResponse(control.requestId, {}));
    return;
  }

  const toolName = control.toolName ?? "tool";
  const input = control.input ?? {};

  // A guarded session (a Mono) has full access but for one thing: a command
  // that cannot be undone goes to the user like any other request.
  const guardedAllow =
    live.runtimeMode === "full-access" &&
    dangerGuarded(sessionId) &&
    dangerReason(input.command, { cwd: live.settings.cwd }) === null;
  // A call the transcript has no row for comes from a background subagent.
  const childCall =
    !!control.toolUseId && !live.toolsById.has(control.toolUseId);

  if (live.cancelled || live.muteUpdates) {
    // Stop ends the turn, not the background subagents: under plain full
    // access they are never asked, so a guarded session lets them go on.
    const decision =
      !live.muteUpdates && guardedAllow && childCall ? "allow" : "deny";
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult(decision, input),
      ),
    ).catch(() => undefined);
    return;
  }

  if (toolName === "AskUserQuestion") {
    const questions = questionsFromUnknown(input);
    const uiId = live.nextApprovalUiId++;
    const pending = waitQuestion(live, uiId, control.requestId, {
      type: "question.asked",
      requestId: uiId,
      title:
        questionPromptTitle(questions) || extractAskUserQuestionTitle(input),
      questions,
      callId: control.toolUseId,
    });
    showNextQuestion(live);
    const outcome = await pending;
    const decision =
      outcome === "cancelled"
        ? "cancelled"
        : outcome.kind === "answered"
          ? "answered"
          : "skipped";
    live.onEvent({ type: "question.resolved", requestId: uiId, decision });
    showNextQuestion(live);
    if (outcome === "cancelled") return;
    const response =
      outcome.kind === "answered"
        ? {
            behavior: "allow",
            updatedInput: askUserQuestionAllowInput(input, outcome),
          }
        : {
            behavior: "deny",
            message: "User cancelled tool execution.",
          };
    await writeJson(
      sessionId,
      buildControlResponse(control.requestId, response),
    );
    return;
  }

  if (toolName === "ExitPlanMode") {
    const plan = extractExitPlanModePlan(input);
    if (plan) live.onEvent({ type: "plan", text: plan });
    await writeJson(
      sessionId,
      buildControlResponse(control.requestId, {
        behavior: "deny",
        message:
          "The client captured your proposed plan. Stop here and wait for the user's feedback or implementation request in a later turn.",
      }),
    );
    return;
  }

  // A subagent's call that is allowed without asking gets no row of its own.
  if (!(guardedAllow && childCall && !live.planning))
    applyKnownToolInput(live, toolName, input, control.toolUseId);

  if (live.planning) {
    const kind = toolKindFromName(toolName);
    // The guard's launch rules send every command here, the ones a plan
    // turn may run too; those are allowed as the CLI would by itself.
    const looking =
      live.settings.guarded &&
      !input.dangerouslyDisableSandbox &&
      readOnlyCommand(input.command);
    const decision =
      kind === "read" || kind === "search" || looking ? "allow" : "deny";
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult(decision, input),
      ),
    );
    return;
  }

  // The check reads any tool that carries a command (Bash, Monitor), not
  // only Bash.
  const undoable = !dangerGuarded(sessionId) || guardedAllow;
  if ((live.runtimeMode === "full-access" && undoable) ||
      (toolName === "Bash" && !input.dangerouslyDisableSandbox &&
        habitAppRead(live.habitAppCli, input.command))) {
    await writeJson(
      sessionId,
      buildControlResponse(
        control.requestId,
        toClaudePermissionResult("allow", input),
      ),
    );
    return;
  }

  const uiId = live.nextApprovalUiId++;
  const pending = waitApproval(live, uiId, control.requestId, input);
  live.onEvent({
    type: "approval.requested",
    requestId: uiId,
    title: toolTitle(toolName, input),
    kind: toolKindFromName(toolName),
    callId: control.toolUseId,
    preview: previewFromTool(toolName, input),
  });
  const decision = await pending;
  live.onEvent({ type: "approval.resolved", requestId: uiId, decision });
  if (decision === "cancelled") return;
  await writeJson(
    sessionId,
    buildControlResponse(
      control.requestId,
      toClaudePermissionResult(decision, input),
    ),
  );
}

function applyKnownToolInput(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
  callId?: string,
): void {
  if (!callId || Object.keys(input).length === 0) return;
  const existing = live.toolsById.get(callId);
  if (existing) {
    existing.input = input;
    existing.title = toolTitle(toolName, input);
  }
  live.onEvent({
    type: "tool.updated",
    callId,
    title: toolTitle(toolName, input),
    kind: toolKindFromName(toolName),
    status: "pending",
    preview: previewFromTool(toolName, input),
  });
}

function waitApproval(
  live: Live,
  uiId: number,
  requestId: string,
  input: Record<string, unknown>,
): Promise<ApprovalOutcome> {
  return new Promise<ApprovalOutcome>((resolve) => {
    live.approvals.set(uiId, { requestId, input, resolve });
  }).finally(() => {
    live.approvals.delete(uiId);
  });
}

function waitQuestion(
  live: Live,
  uiId: number,
  requestId: string,
  event: Extract<HarnessEvent, { type: "question.asked" }>,
): Promise<UserQuestionReply | "cancelled"> {
  return new Promise<UserQuestionReply | "cancelled">((resolve) => {
    live.questions.set(uiId, { requestId, event, resolve });
  }).finally(() => {
    live.questions.delete(uiId);
  });
}

function showNextQuestion(live: Live): void {
  if (live.muteUpdates || live.cancelled) return;
  if (
    live.visibleQuestionId !== null &&
    live.questions.has(live.visibleQuestionId)
  )
    return;
  const next = live.questions.entries().next().value;
  live.visibleQuestionId = next?.[0] ?? null;
  if (next) live.onEvent(next[1].event);
}

function emitTaskListIfNeeded(
  live: Live,
  toolName: string,
  input: Record<string, unknown>,
): void {
  if (!isTodoTool(toolName)) return;
  const items = taskListFromTodos(input);
  if (items) live.onEvent({ type: "tasks.updated", items });
}

function handleAgentLifecycle(
  live: Live,
  rec: Record<string, unknown>,
): boolean {
  const started = parseTaskStarted(rec);
  if (started) {
    if (started.ambient) return true;
    if (!isAgentTaskType(started.taskType)) return true;
    live.agentTasks.set(started.taskId, {
      taskId: started.taskId,
      toolUseId: started.toolUseId,
      description: started.description,
      backgrounded: started.backgrounded,
    });
    upsertAgentTool(
      live,
      started.toolUseId,
      started.description,
      "in_progress",
    );
    return true;
  }

  const progress = parseTaskProgress(rec);
  if (progress) {
    const task = live.agentTasks.get(progress.taskId);
    const title = progress.description || task?.description || "Subagent";
    const detail =
      progress.summary ||
      progress.lastToolName ||
      (progress.subagentType
        ? `${progress.subagentType.replace(/[_-]+/g, " ")} subagent`
        : undefined);
    upsertAgentTool(
      live,
      progress.toolUseId ?? task?.toolUseId,
      title,
      "in_progress",
      detail,
    );
    return true;
  }

  const updated = parseTaskUpdated(rec);
  if (updated) {
    const task = live.agentTasks.get(updated.taskId);
    if (task && updated.backgrounded !== undefined) {
      task.backgrounded = updated.backgrounded;
    }
    if (task && updated.description) task.description = updated.description;
    if (isTerminalAgentTaskStatus(updated.status)) {
      completeAgentTask(
        live,
        updated.taskId,
        updated.status === "completed" ? "completed" : "failed",
        updated.error,
      );
    }
    return true;
  }

  const notice = parseTaskNotification(rec);
  if (notice) {
    if (!notice.ambient) {
      completeAgentTask(
        live,
        notice.taskId,
        notice.status === "completed" ? "completed" : "failed",
        notice.summary || undefined,
      );
    }
    return true;
  }

  const allTasks = parseBackgroundTasks(rec);
  if (!allTasks) return false;
  const next = new Set(allTasks.map((task) => task.taskId));
  const liveTasks = allTasks.filter((task) => isAgentTaskType(task.taskType));
  for (const id of [...live.agentTasks.keys()]) {
    if (!next.has(id) && live.agentTasks.get(id)?.backgrounded)
      completeAgentTask(live, id, "completed");
  }
  for (const row of liveTasks) {
    if (live.agentTasks.has(row.taskId)) continue;
    // The list carries no tool_use_id and often lands before task_started, so
    // find the Agent call that spawned it rather than opening a second row.
    const toolUseId = unclaimedAgentCall(live, row.description);
    live.agentTasks.set(row.taskId, {
      taskId: row.taskId,
      toolUseId,
      description: row.description,
      backgrounded: true,
    });
    upsertAgentTool(live, toolUseId, row.description, "in_progress");
  }
  return true;
}

function handleToolProgress(live: Live, rec: Record<string, unknown>): void {
  const progress = parseToolProgress(rec);
  if (!progress) return;
  const tool =
    live.toolsById.get(progress.toolUseId) ??
    (progress.parentToolUseId
      ? live.toolsById.get(progress.parentToolUseId)
      : undefined);
  if (!tool || !isAgentToolName(tool.name)) return;
  live.onEvent({
    type: "tool.updated",
    callId: tool.id,
    title: tool.title,
    kind: "agent",
    status: "in_progress",
  });
  // Progress names the call in flight. That is a step in the run, not the
  // result of it, so it goes to the panel rather than onto the Agent row.
  if (progress.toolName) {
    live.onEvent({
      type: "agent.step",
      callId: tool.id,
      stepId: progress.toolUseId,
      kind: "tool",
      text: progress.toolName,
      status: "in_progress",
      ...(progress.subagentType ? { agentType: progress.subagentType } : {}),
    });
  }
}

/**
 * The Agent call a subagent message belongs to, or nothing when the message
 * came from somewhere the parent transcript has no row for.
 */
function subagentParent(
  live: Live,
  rec: Record<string, unknown>,
): InFlightTool | undefined {
  const parentId = stringField(rec, "parent_tool_use_id");
  if (!parentId) return undefined;
  const parent = live.toolsById.get(parentId);
  if (!parent || !isAgentToolName(parent.name)) return undefined;
  return parent;
}

/**
 * A call a subagent made, mirrored onto the Agent row that spawned it. The
 * parent keeps its own "still running" status; the step is what the panel
 * under that row reads back.
 */
function noteSubagentTool(
  live: Live,
  rec: Record<string, unknown>,
  id: string,
  name: string,
  input: Record<string, unknown>,
): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  const title = toolTitle(name, input);
  // No detail: the Agent row's detail is the report the run hands back, and
  // writing the call of the moment there would leave whatever the subagent
  // happened to do last standing in as its result.
  live.onEvent({
    type: "tool.updated",
    callId: parent.id,
    title: parent.title,
    kind: "agent",
    status: "in_progress",
  });
  if (!id) return;
  const preview = previewFromTool(name, input);
  live.onEvent({
    type: "agent.step",
    callId: parent.id,
    stepId: id,
    kind: "tool",
    text: title,
    toolKind: toolKindFromName(name),
    status: "in_progress",
    ...(preview ? { preview } : {}),
  });
}

/**
 * What a subagent said and thought on its way through the work. Its prose
 * never joins the parent transcript — that would read as the main agent
 * talking — but it is the most legible thing in the panel for its own row.
 */
function noteSubagentNarration(live: Live, rec: Record<string, unknown>): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  const model = stringField(asRecord(rec.message), "model");
  if (model)
    live.onEvent({
      type: "tool.updated",
      callId: parent.id,
      kind: "agent",
      agentModel: model,
    });
  const messageId = assistantMessageId(rec) ?? crypto.randomUUID();
  const thinking = assistantThinkingBlocks(rec).join("").trim();
  if (thinking) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: `${messageId}:thinking`,
      kind: "reasoning",
      text: thinking,
    });
  }
  const text = assistantTextBlocks(rec).join("").trim();
  if (text) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: `${messageId}:text`,
      kind: "message",
      text,
    });
  }
}

/** Settles the subagent's own tool rows once their results come back. */
function noteSubagentResults(live: Live, rec: Record<string, unknown>): void {
  const parent = subagentParent(live, rec);
  if (!parent) return;
  for (const result of toolResultsFromUserMessage(rec)) {
    live.onEvent({
      type: "agent.step",
      callId: parent.id,
      stepId: result.toolUseId,
      kind: "tool",
      text: "",
      status: result.isError ? "failed" : "completed",
      ...(result.isError && result.text ? { detail: result.text } : {}),
    });
  }
}

/** The latest Agent call with this description that no task has claimed yet. */
function unclaimedAgentCall(
  live: Live,
  description: string,
): string | undefined {
  const claimed = new Set(
    [...live.agentTasks.values()].map((task) => task.toolUseId),
  );
  let match: string | undefined;
  for (const tool of live.toolsById.values()) {
    if (!isAgentToolName(tool.name) || claimed.has(tool.id)) continue;
    if (stringField(tool.input, "description") === description) match = tool.id;
  }
  return match;
}

function upsertAgentTool(
  live: Live,
  callId: string | undefined,
  title: string,
  status: string,
  detail?: string,
): void {
  const id = callId ?? `agent:${title}`;
  const existing = live.toolsById.get(id);
  if (!existing) {
    live.toolsById.set(id, {
      id,
      name: "Agent",
      input: {},
      partialJson: "",
      title,
    });
    live.onEvent({
      type: "tool.started",
      callId: id,
      title,
      kind: "agent",
      status,
    });
    if (
      status !== "in_progress" &&
      status !== "pending" &&
      status !== "running"
    ) {
      live.onEvent({
        type: "tool.updated",
        callId: id,
        title,
        kind: "agent",
        status,
        ...(detail ? { detail } : {}),
      });
    }
    return;
  }
  if (title) existing.title = title;
  live.onEvent({
    type: "tool.updated",
    callId: id,
    title: existing.title,
    kind: "agent",
    status,
    ...(detail ? { detail } : {}),
  });
}

function completeAgentTask(
  live: Live,
  taskId: string,
  status: string,
  detail?: string,
): void {
  const task = live.agentTasks.get(taskId);
  live.agentTasks.delete(taskId);
  if (task) {
    upsertAgentTool(
      live,
      task.toolUseId,
      task.description,
      status,
      detail ?? (status === "failed" ? "Subagent failed." : undefined),
    );
  }
}

function nextControlId(live: Live): string {
  live.nextControlId += 1;
  return `monocode_${live.nextControlId}`;
}

function writeJson(
  sessionId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  return writeChild(sessionId, JSON.stringify(payload));
}

function settingsKeyFor(input: HarnessSessionInput): string {
  return JSON.stringify(claudeSettings(input));
}

/** Exported for tests. */
export function __claudeTestReset(): void {
  for (const live of liveByThread.values()) {
    live.control.close();
  }
  liveByThread.clear();
  watchers.clear();
  settingsTails.clear();
  turnTails.clear();
  resumeByThread.clear();
  tasksByThread.clear();
  cancelledThreads.clear();
}

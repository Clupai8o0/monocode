import { interruptedStart } from "../../core/turnStart";
import { StartCancelled } from "../../core/startGate";
import { TurnNotReadyError } from "../../core/types";
import { habitAppRead } from "../../core/habitAppRead";
import { dangerGuarded } from "../../core/dangerGuard";
import { dangerReason } from "../../../../features/sessions/model/dangerousCommand";
import { readOnlyCommand } from "../../../../features/sessions/model/readOnlyCommand";
import { effortAutoFor } from "../../../../features/sessions/model/effortAuto";
import { report } from "../../../../platform/errors/report";
import { ClaudeControl, ClaudeControlTimeout } from "./claudeControl";
import {
  ClaudeRecovery,
  claudeExitReason,
  connectionStatus,
  restartTimeout,
  slowStart,
  startTimeout,
} from "./claudeRecovery";
import { ClaudeJobs } from "./claudeJobs";
import {
  claudeSettings,
  claudeRestartReason,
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
  usageLimitFromRateLimitEvent,
  type ClaudeControlRequest,
} from "./claudeProtocol";
import { extractShellCommand, isAgentToolName } from "../../core/preview";
import { shellEventFields } from "../../core/shellCommand";
import { shellCommandOf } from "../../core/shellIntent";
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
  /** Goes up with every process, so a late reply for a dead one is ignored. */
  generation: number;
  /** Resolves when the current process is reported gone. */
  exited: Promise<void>;
  initializing: boolean;
  /** The chat shows that Claude is slow to start. */
  slowStart: boolean;
  recovery: ClaudeRecovery;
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
  return queueClaudeTurn(input, (live) => runTurn(live, input), input.signal);
}

export function compactClaudeContext(
  input: CompactContextInput,
): Promise<void> {
  return queueClaudeTurn(input, async (live) => {
    if (input.canStart?.() === false) return;
    live.manualCompaction = true;
    live.compactionConfirmed = false;
    try {
      await runTurn(live, {
        ...input,
        modelSettings: undefined,
        text: "/compact",
        attachments: [],
        onTurnResult: (result) => {
          if (result.status !== "completed") live.compactionConfirmed = false;
        },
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
  signal?: AbortSignal,
): Promise<void> {
  const start = async () => {
    try {
      const { work } = await serializeSettings(input.sessionId, async () => {
        const before = liveByThread.get(input.sessionId);
        if (cancelledThreads.delete(input.sessionId) || signal?.aborted) {
          return { work: Promise.resolve() };
        }
        const abort = () => {
          void cancelClaudeTurn(input.sessionId).catch((error) =>
            report(error, "claude.cancel"),
          );
        };
        signal?.addEventListener("abort", abort, { once: true });
        const live = await ensureLive(input).finally(() =>
          signal?.removeEventListener("abort", abort),
        );
        // A cancel that arrived while this turn was starting Claude must still stop the turn.
        if (
          cancelledThreads.delete(input.sessionId) ||
          signal?.aborted ||
          live.muteUpdates ||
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
      cancelledThreads.delete(input.sessionId);
    }
  });
  return current;
}

export async function steerClaudeTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live?.activeTurn || live.cancelled)
    throw new TurnNotReadyError("No active turn to steer");

  const message = buildClaudeUserMessage({
    text: input.text,
    attachments: input.attachments,
    effort: input.modelSettings?.effort,
  });
  const content = (message.message as { content: unknown[] }).content;
  if (content.length === 0) return;

  await live.recovery.steer(message);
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

export async function cancelClaudeTurn(
  sessionId: string,
  options?: { heldBack?: boolean },
): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live) {
    // A turn the registry stops by itself never arrives here, and a marker
    // left for it would cancel the next send. Any other Stop without a child
    // is for a turn that is starting Claude or that the app is still preparing.
    if (!options?.heldBack || turnTails.has(sessionId)) cancelledThreads.add(sessionId);
    return;
  }
  live.cancelled = true;
  if (live.initializing || !live.alive) {
    await stopClaudeSession(sessionId);
    return;
  }
  if (live.recovery.waiting) {
    finishActiveTurn(live, { status: "interrupted" });
    return;
  }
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

/** The app starts a new message. A Stop kept for one the app dropped by itself would
 * stop this one. A message already on its way here still meets its Stop. */
export function forgetClaudeEarlyStop(sessionId: string): void {
  if (!turnTails.has(sessionId)) cancelledThreads.delete(sessionId);
}

export async function stopClaudeSession(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live && turnTails.has(sessionId)) {
    // The executable may still be resolving, before there is a child to stop.
    cancelledThreads.add(sessionId);
  } else {
    cancelledThreads.delete(sessionId);
  }
  liveByThread.delete(sessionId);
  remoteControlEnded(sessionId);
  if (live) {
    live.alive = false;
    live.control.close();
    live.jobs.clear();
    // Take back "still waiting" and "carrying on" while events still get out.
    live.recovery.cancel();
    endSlowStart(live);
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
  const { generation } = live;
  const current = () =>
    liveByThread.get(sessionId) === live &&
    live.alive &&
    live.generation === generation;
  void live.control
    .request(remoteControlSwitch(enabled))
    .then((reply) => {
      if (!current()) return;
      noteRemoteControlReply(sessionId, enabled, reply);
    })
    .catch((error: unknown) => {
      if (!current()) return;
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
  return !!live && (live.activeTurn || (live.alive && live.jobs.size > 0));
}

export function applyClaudeSettings(
  input: HarnessSessionInput,
): Promise<ApplySettingsResult> {
  return serializeSettings(input.sessionId, async () => {
    const live = liveByThread.get(input.sessionId);
    if (!live) {
      return { status: "applied" };
    }
    // A change made between sends keeps a running plan turn in plan mode;
    // the next send says again whether it plans.
    const planning =
      input.intent === undefined && live.planning && live.activeTurn;
    const next = planning ? { ...input, intent: "plan" as const } : input;
    if (!live.alive) {
      // Between a killed child and its replacement, which launches with these.
      // The conversation stays in its folder and on the account that owns it;
      // the next send still sees either change and restarts for it.
      live.settings = {
        ...claudeSettings(next),
        cwd: live.settings.cwd,
        account: live.settings.account,
      };
      live.settingsKey = JSON.stringify(live.settings);
      live.runtimeMode = next.runtimeMode;
      live.planning = next.intent === "plan";
      live.deferredReason = undefined;
      return { status: "applied" };
    }
    return applyLiveSettings(next, live);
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
      if (live.settings.guarded !== next.guarded) {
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
  const live = liveByThread.get(input.sessionId) ?? existing;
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
  retried = false,
): Promise<Live> {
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
  const live: Live = {
    alive: true,
    initializing: true,
    slowStart: false,
    recovery: new ClaudeRecovery(
      (event) => live.onEvent(event),
      (message) => writeJson(input.sessionId, message),
      (error) => {
        void writeFailed(live, error);
      },
    ),
    settings: claudeSettings(input),
    control: new ClaudeControl(
      () => nextControlId(live),
      (frame) => writeJson(input.sessionId, frame),
    ),
    generation: 0,
    exited: Promise.resolve(),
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
  const { sessionId } = input;
  liveByThread.set(sessionId, live);
  if (cancelledThreads.has(sessionId)) {
    await stopClaudeSession(sessionId);
    return live;
  }
  try {
    await launchChild(input, path, live, resumeId);
  } catch (error) {
    if (interruptedStart(input, error)) {
      live.muteUpdates = true;
      if (liveByThread.get(sessionId) === live) {
        liveByThread.delete(sessionId);
      }
      return live;
    }
    if (live.cancelled || live.muteUpdates) return live;
    const missing = live.pendingResume?.missing;
    const timedOut = error instanceof ClaudeControlTimeout;
    const died = error instanceof ClaudeExit;
    if (missing || (!retried && (timedOut || died))) {
      // No user message has been written. Keep the original resume target, but
      // never reuse a fresh --session-id that the failed process may own.
      if (missing) {
        resumeByThread.delete(sessionId);
        tasksByThread.delete(sessionId);
        input.onEvent({
          type: "status",
          text: "The earlier conversation is no longer available, so this continues in a new one.",
        });
      }
      return startClaudeProcess(input, path, missing ? undefined : resumeId, true);
    }
    liveByThread.delete(sessionId);
    if (died && !missing) {
      live.onEvent({ type: "session.ended", code: error.code });
    }
    throw timedOut ? new Error(startTimeout) : error;
  }
  return live;
}

class ClaudeExit extends Error {
  constructor(readonly code: number | null) {
    super(claudeExitReason(code));
  }
}

function restartKilledChild(
  input: HarnessSessionInput,
  path: string,
  live: Live,
  exit: ClaudeExit,
): boolean {
  if (
    exit.code !== 137 ||
    !live.activeTurn ||
    live.cancelled ||
    live.muteUpdates ||
    live.manualCompaction ||
    live.pendingResume?.missing
  ) {
    return false;
  }
  const { sessionId } = input;
  return live.recovery.restart(() =>
    serializeSettings(sessionId, async () => {
      if (live.cancelled || live.muteUpdates || !live.activeTurn) return;
      try {
        await launchChild(input, path, live, live.claudeSessionId);
      } catch (error) {
        if (live.cancelled || live.muteUpdates) return;
        if (error instanceof StartCancelled) {
          liveByThread.delete(sessionId);
          finishActiveTurn(live, { status: "interrupted" });
          return;
        }
        if (
          error instanceof ClaudeExit &&
          restartKilledChild(input, path, live, error)
        ) {
          return;
        }
        liveByThread.delete(sessionId);
        const code = error instanceof ClaudeExit ? error.code : null;
        live.onEvent({ type: "session.ended", code });
        // Without its conversation Claude quits with a code that says nothing,
        // so the reason stays the one it was stopped for.
        const reason = live.pendingResume?.missing ? exit
          : error instanceof ClaudeControlTimeout ? new Error(restartTimeout)
            : error instanceof Error ? error : new Error(String(error));
        failClaudeTurn(live, reason);
      }
    }),
  );
}

async function launchChild(
  input: HarnessSessionInput,
  path: string,
  live: Live,
  resumeId?: string,
): Promise<void> {
  const { sessionId } = input;
  const launch = launchOptions(live.settings, resumeId, live.claudeSessionId);
  live.pendingResume = resumeId
    ? {
        missingMessage: `No conversation found with session ID: ${resumeId}`,
        missing: false,
      }
    : undefined;
  live.alive = true;
  live.initializing = true;
  live.generation += 1;
  live.lastCostUsd = 0;
  let exit: ClaudeExit | undefined;
  let spawned = false;
  let noteExit = () => {};
  live.exited = new Promise<void>((resolve) => {
    noteExit = resolve;
  });
  // A limit the last process reported says nothing about this one.
  live.usageLimit = null;
  const current = () =>
    liveByThread.get(sessionId) === live && !live.muteUpdates && !exit;

  watchChild(
    sessionId,
    (line) => {
      if (!current()) return;
      if (live.held) {
        live.held.push(() => handleLine(sessionId, live, line));
      } else {
        handleLine(sessionId, live, line);
      }
    },
    (code) => {
      const ended = () => {
        if (!current()) return;
        exit = new ClaudeExit(code ?? null);
        noteExit();
        live.alive = false;
        live.control.close();
        live.jobs.clear();
        if (live.initializing) return;
        remoteControlEnded(sessionId);
        if (restartKilledChild(input, path, live, exit)) {
          // The old process cannot receive a reply. Close its requests
          // without writing their control responses to the replacement.
          for (const pending of live.approvals.values()) {
            pending.resolve("cancelled");
          }
          for (const pending of live.questions.values()) {
            pending.resolve("cancelled");
          }
          live.turnResultSeen = true;
          return;
        }
        liveByThread.delete(sessionId);
        live.onEvent({ type: "session.ended", code });
        failClaudeTurn(live, exit);
      };
      // The exit waits its turn too, behind the lines that came before it.
      if (live.held) {
        live.held.push(ended);
      } else {
        ended();
      }
    },
    (line) => {
      if (
        current() &&
        live.pendingResume &&
        line.trim() === live.pendingResume.missingMessage
      ) {
        live.pendingResume.missing = true;
      }
    },
  );

  let warning: ReturnType<typeof setTimeout> | undefined;
  try {
    await spawnChild(
      sessionId,
      path,
      buildClaudeSpawnArgs(launch),
      input.cwd,
      { provider: "claude", id: input.providerAccountId ?? "default" },
      "claude",
      undefined,
      undefined,
      effortAutoFor(sessionId, input.ephemeral),
    );
    spawned = true;
    // The bridge can deliver an early exit before spawnChild returns.
    if (exit) throw exit;
    if (!current()) return;
    warning = setTimeout(() => {
      live.slowStart = true;
      live.onEvent(connectionStatus(slowStart));
    }, 5000);
    const reply = await live.control.request({ subtype: "initialize" }, 60000);
    if (exit) throw exit;
    if (!current()) return;
    live.initializing = false;
    live.pendingResume = undefined;
    resumeByThread.set(sessionId, {
      sessionId: live.claudeSessionId,
      cwd: input.cwd,
      providerAccountId: input.providerAccountId ?? "default",
    });
    startRemoteControlAfterInit(sessionId, live, reply);
    if (!live.activeTurn) {
      live.onEvent({
        type: "session.providerBound",
        providerSessionId: live.claudeSessionId,
      });
      live.onEvent({ type: "session.started" });
    }
  } catch (error) {
    // Writing to a dead process can fail before its exit is reported.
    if (
      spawned &&
      !exit &&
      !live.muteUpdates &&
      !(error instanceof ClaudeControlTimeout)
    ) {
      await exitReported(live);
    }
    if (!live.muteUpdates) {
      live.alive = false;
      live.control.close();
      unwatchChild(sessionId);
      if (!(error instanceof StartCancelled)) {
        await killChild(sessionId).catch((reason) => report(reason, "claude.stop"));
      }
    }
    throw exit ?? error;
  } finally {
    clearTimeout(warning);
    endSlowStart(live);
  }
}

/** Writing to a dead process fails a moment before its exit is reported. */
function exitReported(live: Live): Promise<unknown> {
  return Promise.race([
    live.exited,
    new Promise((resolve) => setTimeout(resolve, 1000)),
  ]);
}

/** The message that carries the turn on could not be written. */
async function writeFailed(live: Live, error: Error): Promise<void> {
  const { generation, turnDone } = live;
  await exitReported(live);
  // The exit has already restarted or ended the turn, or it was stopped.
  if (
    !live.alive ||
    live.generation !== generation ||
    live.turnDone !== turnDone ||
    !live.activeTurn ||
    live.muteUpdates
  ) {
    return;
  }
  if (live.cancelled) {
    finishActiveTurn(live, { status: "interrupted" });
    return;
  }
  if (!live.turnFailed) {
    live.onEvent({ type: "session.error", message: error.message });
  }
  failClaudeTurn(live, error);
}

function endSlowStart(live: Live): void {
  if (live.slowStart) {
    live.slowStart = false;
    live.onEvent(connectionStatus(""));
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
    if (joiningProvider) {
      await live.recovery.steer(message);
    } else {
      await live.recovery.send(message);
    }
    live.recovery.accepted = true;
    input.onAccepted?.();
    await turnPromise;
  } catch (error) {
    // A failed write can also end the turn before we start waiting for it.
    void turnPromise.catch(() => undefined);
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
    const { generation } = live;
    void handleControlRequest(sessionId, live, control).catch(
      (error: unknown) => {
        if (live.muteUpdates || live.turnDone !== turn) return;
        // The process that asked is gone, so nobody is waiting for the answer.
        if (!live.alive || live.generation !== generation) return;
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
    if (!isSubagentMessage(rec)) {
      noteClaudeTurnStarted(live);
      live.recovery.woke();
      const event = asRecord(rec.event);
      if (event?.type === "message_start") {
        live.recovery.replyStarted(stringField(asRecord(event.message), "id"));
      }
    }
    handleStreamEvent(live, rec);
    return;
  }
  if (type === "assistant") {
    if (!isSubagentMessage(rec)) {
      noteClaudeTurnStarted(live);
      if (live.recovery.assistant(rec)) return;
    }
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
    if (rec.subtype === "init" && !isSubagentMessage(rec)) {
      live.recovery.woke();
    }
    if (rec.subtype === "api_retry" && !live.cancelled && !isSubagentMessage(rec)) {
      live.recovery.retry(rec);
      return;
    }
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

function shellFields(
  callId: string,
  name: string,
  input: Record<string, unknown>,
  status?: string,
) {
  return shellEventFields(
    callId,
    toolKindFromName(name),
    name,
    shellCommandOf(extractShellCommand(input)),
    status,
  );
}

function handleStreamEvent(live: Live, rec: Record<string, unknown>): void {
  const subagent = isSubagentMessage(rec);
  const delta = streamDeltaFromEvent(rec);
  if (delta) {
    if (subagent) return;
    live.recovery.reconnected();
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
    live.recovery.reconnected();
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
      ...shellFields(
        tool.id,
        tool.name,
        tool.input,
        isAgentToolName(tool.name) ? "in_progress" : "pending",
      ),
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
      ...shellFields(tool.id, tool.name, parsed, "pending"),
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
          ...shellFields(
            streamed.id,
            streamed.name,
            use.input,
            isAgentToolName(streamed.name) ? "in_progress" : "pending",
          ),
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
      ...shellFields(
        tool.id,
        tool.name,
        tool.input,
        isAgentToolName(tool.name) ? "in_progress" : "pending",
      ),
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
    live.recovery.toolResult();
    const tool = live.toolsById.get(result.toolUseId);
    if (!tool) continue;
    const toolStatus = result.isError ? "failed" : "completed";
    live.onEvent({
      type: "tool.updated",
      callId: tool.id,
      title: tool.title,
      kind: toolKindFromName(tool.name),
      status: toolStatus,
      detail: result.text || undefined,
      preview: previewFromTool(tool.name, tool.input, result.text),
      ...shellFields(tool.id, tool.name, tool.input, toolStatus),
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
    // It can also be what held back a continue after a dropped reply.
    if (live.recovery.wakeEnded() && live.cancelled) {
      // Nothing is running, so no result will come to end the turn.
      finishActiveTurn(live, { status: "interrupted" });
    }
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

  // A replacement can report a zero-turn startup error before it exits.
  // Initialization owns that failure, not the turn waiting for its continue.
  if (live.initializing) return;
  const usageLimit = live.usageLimit ?? (isUsageLimitResult(rec) ? {} : null);
  live.usageLimit = null;
  const queued =
    typeof rec.queued_turn_count === "number" && rec.queued_turn_count > 0;
  const result = live.recovery.result(
    rec,
    {
      limited: !!usageLimit,
      cancelled: live.cancelled || live.muteUpdates,
      canContinue: !queued && !live.manualCompaction,
      queued,
    },
    (diagnostic) => handleAssistant(live, diagnostic),
  );
  if (!result) {
    live.turnResultSeen = true;
    return;
  }
  if (result.status === "failed" && result.error && !live.cancelled) {
    live.onEvent({ type: "session.error", message: result.error });
  }
  // A refused window can still fall back to another model, so only a turn
  // that ended in error was stopped by it.
  const turnErrored = rec.is_error === true || result.status === "failed";
  if (usageLimit && turnErrored && !live.cancelled) {
    live.onEvent({ type: "usage.limited", ...usageLimit });
  }
  live.turnResultSeen = true;
  // The next queued message may be the user's own.
  live.habitAppCli = undefined;
  if (queued) {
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
        !live.recovery.busy && habitAppRead(live.habitAppCli, input.command))) {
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
    ...shellFields(callId, toolName, input, "pending"),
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
    live.jobs.link(row.taskId, toolUseId ?? `agent:${row.description}`);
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
    live.recovery.cancel();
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

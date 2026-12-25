import { TurnNotReadyError } from "../../core/types";
import { nativeModelId } from "../../../../features/sessions/model/models";
import { sameProviderAccountId } from "../../../../features/providers/model/providerAccounts";
import type { UserQuestionReply } from "../../../../features/sessions/model/userQuestion";
import {
  killChild,
  resolveCodexBinary,
  restoreMonoCodexAgentState,
  spawnChild,
  unwatchChild,
  watchChild,
} from "../../core/child";
import {
  asRecord,
  buildThreadStartParams,
  buildTurnSteerParams,
  isRecoverableThreadResumeError,
  stringField,
} from "./codexProtocol";
import { JsonRpcClient } from "../../core/jsonRpc";
import {
  checkAccountModel,
  clearAccountModelCache,
  reportModelFallback,
  type ModelFallback,
} from "./accountModels";
import { codexAsyncQuestionResponse } from "./codexQuestions";
import { prepareCodexMonoContext } from "./codexStore";
import type {
  ApprovalDecision,
  CompactContextInput,
  HarnessSessionInput,
  RewindLastTurnInput,
  RewindLastTurnResult,
  SendTurnInput,
  SteerTurnInput,
} from "../../core/types";
import {
  clearServerRequests,
  handleServerRequest,
  type Live,
} from "./codexTurnState";
import {
  finishActiveTurn,
  finishCancelledTurn,
  handleNotification,
} from "./codexNotifications";
import { runTurn, runCompaction } from "./codexTurns";
import { dangerGuarded } from "../../core/dangerGuard";

function trackNotificationQueue(live: Live, queued: Promise<void>): void {
  live.notificationQueue = queued;
  void queued.then(() => {
    if (live.notificationQueue === queued) live.notificationQueue = null;
  });
}

type Resume = {
  threadId: string;
  cwd: string;
  providerAccountId?: string;
  ephemeral?: boolean;
  codexStore?: "mono";
};

const liveByThread = new Map<string, Live>();
const resumeByThread = new Map<string, Resume>();
const cancelledThreads = new Set<string>();
/** Cancels during startup or a model lookup belong only to the pending send. */
const startingThreads = new Map<string, number>();
const startingRpcs = new Map<string, JsonRpcClient>();

type Started = { live: Live; fallback: ModelFallback | null };

async function startLive(
  input: HarnessSessionInput,
  forTurn = false,
): Promise<Started> {
  const id = input.sessionId;
  startingThreads.set(id, (startingThreads.get(id) ?? 0) + 1);
  try {
    return await ensureLive(input, forTurn);
  } catch (error) {
    cancelledThreads.delete(id);
    throw error;
  } finally {
    const left = (startingThreads.get(id) ?? 1) - 1;
    if (left > 0) startingThreads.set(id, left);
    else startingThreads.delete(id);
  }
}

/** Codex's own words when a steer finds no matching running turn. */
const STEER_MISSED =
  /no active turn|expected active turn id|no_active_turn|expected_turn_mismatch/i;

let resolveCodexBinaryImpl: () => Promise<{ path: string }> =
  resolveCodexBinary;

/** Test seam. */
export function setCodexBinaryResolver(
  fn: () => Promise<{ path: string }>,
): void {
  resolveCodexBinaryImpl = fn;
}

export async function sendCodexTurn(input: SendTurnInput): Promise<void> {
  const { live, fallback } = await startLive(input, true);
  if (cancelledThreads.delete(input.sessionId) || input.signal?.aborted) return;

  live.onEvent = input.onEvent;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      if (input.signal?.aborted) return;
      live.runtimeMode = input.runtimeMode;
      live.dangerGuard = dangerGuarded(input.sessionId);
      live.habitAppCli = input.habitAppCli;
      live.planning = input.intent === "plan";
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        await runTurn(
          live,
          input,
          fallback,
          () => cancelCodexTurn(input.sessionId),
          (turnId) => interruptTurn(live, turnId),
        );
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      } finally {
        live.habitAppCli = undefined;
      }
    });
  await live.turns;
}

export async function compactCodexContext(
  input: CompactContextInput,
): Promise<void> {
  if (input.ephemeral && !hasLiveCodexSession(input.sessionId, true)) {
    throw new Error("Send a message before compacting this chat");
  }
  const { live, fallback } = await startLive(input);
  if (cancelledThreads.delete(input.sessionId)) return;

  live.onEvent = input.onEvent;
  live.turns = live.turns
    .catch(() => undefined)
    .then(async () => {
      live.cancelled = false;
      live.muteUpdates = false;
      try {
        // Compaction uses the model of the thread we just opened or resumed.
        if (fallback) reportModelFallback(fallback, live.onEvent);
        await runCompaction(live, (turnId) => interruptTurn(live, turnId));
      } catch (error) {
        if (live.cancelled) return;
        throw error;
      }
    });
  await live.turns;
}

export async function rewindCodexLastTurn(
  input: RewindLastTurnInput,
): Promise<RewindLastTurnResult> {
  // An ephemeral helper has no native turn to revert after its process exits.
  if (input.ephemeral && !hasLiveCodexSession(input.sessionId, true)) {
    return { submitted: false };
  }
  const { live } = await startLive(input);
  if (cancelledThreads.delete(input.sessionId)) return { submitted: false };

  live.onEvent = input.onEvent;
  await live.turns;
  if (live.activeTurnId) {
    throw new Error("Stop the current turn before editing the last message");
  }

  const beforeTurnId = await lastUserTurnId(live, input.providerTurnId);
  await live.rpc.request("thread/revert", {
    threadId: live.threadId,
    beforeTurnId,
  });
  return { submitted: false };
}

async function lastUserTurnId(
  live: Live,
  providerTurnId?: string,
): Promise<string> {
  const exact = providerTurnId?.trim();
  if (exact) return exact;

  const page = await live.rpc.request<{ data?: unknown[] }>(
    "thread/turns/list",
    {
      threadId: live.threadId,
      limit: 100,
      sortDirection: "desc",
      itemsView: "summary",
    },
  );
  const turns = Array.isArray(page.data) ? page.data : [];
  const userTurn = turns.find((candidate) => {
    const turn = asRecord(candidate);
    return (
      Array.isArray(turn?.items) &&
      turn.items.some(
        (item) => stringField(asRecord(item), "type") === "userMessage",
      )
    );
  });
  const latest = asRecord(userTurn);
  const turnId = stringField(latest, "id");
  if (!turnId) throw new Error("Codex did not expose a user turn id to edit");
  return turnId;
}

export async function steerCodexTurn(input: SteerTurnInput): Promise<void> {
  const live = liveByThread.get(input.sessionId);
  if (!live) throw new TurnNotReadyError("No active Codex session");
  const turnId = live.activeTurnId;
  if (!turnId) throw new TurnNotReadyError("No active turn to steer");

  const params = buildTurnSteerParams({
    threadId: live.threadId,
    expectedTurnId: turnId,
    prompt: input.text.trim() || undefined,
    attachments: input.attachments,
  });
  if (
    !params.input ||
    (Array.isArray(params.input) && params.input.length === 0)
  ) {
    return;
  }

  const onEvent = live.onEvent;
  try {
    await live.rpc.request("turn/steer", params);
  } catch (error) {
    // Codex may refuse before its turn-completed notification arrives (or
    // while that notification waits behind other work): still a miss.
    if (
      live.activeTurnId !== turnId ||
      STEER_MISSED.test(error instanceof Error ? error.message : String(error))
    )
      throw new TurnNotReadyError(
        "The Codex turn ended before the follow-up arrived",
      );
    throw error;
  }
  // Only while the same turn still runs for the same owner: a next turn that
  // already took over must not be marked with this turn's id.
  if (live.activeTurnId === turnId && live.onEvent === onEvent)
    onEvent({ type: "turn.started", providerTurnId: turnId });
}

export function respondCodexApproval(
  sessionId: string,
  requestId: number,
  decision: ApprovalDecision,
): void {
  const live = liveByThread.get(sessionId);
  const pending = live?.approvals.get(requestId);
  if (!pending) return;
  pending.resolve(decision);
}

export function respondCodexQuestion(
  sessionId: string,
  requestId: number,
  reply: UserQuestionReply,
): void | Promise<boolean> {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!live || !pending || pending.sending) return;
  if (pending.rpcId !== null || reply.kind === "skipped") {
    pending.resolve(reply);
    return;
  }
  const text = codexAsyncQuestionResponse(pending.event.questions, reply);
  if (!text) {
    pending.resolve({ kind: "skipped" });
    return;
  }
  const turnId = pending.turnId;
  if (!turnId || live.activeTurnId !== turnId) {
    pending.resolve("cancelled");
    return;
  }
  pending.sending = true;
  keepCodexQuestionOpen(sessionId, requestId);
  // Resolves false when the answer did not get through and the question is
  // still open, so the user can answer it again.
  return live.rpc
    .request(
      "turn/steer",
      buildTurnSteerParams({
        threadId: pending.threadId,
        expectedTurnId: turnId,
        prompt: text,
      }),
    )
    .then(() => {
      if (live.questions.get(requestId) === pending) pending.resolve(reply);
      return true;
    })
    .catch((error: unknown) => {
      pending.sending = false;
      if (live.questions.get(requestId) !== pending) return true;
      live.onEvent({
        type: "status",
        text: `Could not send your answer to Codex: ${error instanceof Error ? error.message : String(error)}`,
      });
      return false;
    });
}

export function keepCodexQuestionOpen(
  sessionId: string,
  requestId: number,
): void {
  const live = liveByThread.get(sessionId);
  const pending = live?.questions.get(requestId);
  if (!live || !pending || pending.timer === undefined) return;
  clearTimeout(pending.timer);
  pending.timer = undefined;
  live.onEvent({ type: "question.updated", requestId });
}

export async function cancelCodexTurn(sessionId: string): Promise<void> {
  const live = liveByThread.get(sessionId);
  if (!live || (!live.turnDone && !live.activeTurnId)) {
    if (startingThreads.has(sessionId)) cancelledThreads.add(sessionId);
    return;
  }
  const completion = live.turnDone;
  const waitForTerminal = live.onTurnResult !== undefined;
  live.cancelled = true;
  live.muteUpdates = true;
  clearServerRequests(live);
  const turnId = live.activeTurnId;
  if (turnId) {
    await interruptTurn(live, turnId);
  }
  // The RPC receipt acknowledges the request, not the turn's end. Only the
  // provider terminal notification may settle it; SessionRuntime owns fallback.
  // Legacy callers have no bounded-stop owner yet; retain their best-effort stop.
  if (!waitForTerminal && completion && live.turnDone === completion) {
    finishActiveTurn(live, [
      { type: "message.completed" },
      { type: "reasoning.completed" },
    ]);
  }
}

async function interruptTurn(live: Live, turnId: string): Promise<void> {
  if (live.interruptRequestedFor === turnId) return;
  live.interruptRequestedFor = turnId;
  try {
    await live.rpc.request("turn/interrupt", {
      threadId: live.threadId,
      turnId,
    });
  } catch (error) {
    console.debug("[monocode] Codex interrupt request failed", error);
  }
}

export async function stopCodexSession(sessionId: string): Promise<void> {
  cancelledThreads.delete(sessionId);
  // A cold child is not in liveByThread yet; close its pending initialize RPC
  // before unwatching the exit, or its send holds the registry lane forever.
  startingRpcs.get(sessionId)?.close();
  startingRpcs.delete(sessionId);
  const live = liveByThread.get(sessionId);
  liveByThread.delete(sessionId);
  if (live) {
    live.muteUpdates = true;
    live.turnGeneration += 1;
    clearServerRequests(live);
    live.turnDone?.();
    live.turnDone = null;
    live.turnFailed = null;
    live.rpc.close();
  }
  unwatchChild(sessionId);
  await killChild(sessionId).catch(() => undefined);
}

export async function forgetCodexSession(sessionId: string): Promise<void> {
  resumeByThread.delete(sessionId);
  await stopCodexSession(sessionId);
}

export function bindCodexSession(
  threadId: string,
  providerSessionId: string,
  cwd: string,
  providerAccountId?: string,
): void {
  const providerThreadId = providerSessionId.trim();
  if (!threadId || !providerThreadId || !cwd.trim()) return;
  resumeByThread.set(threadId, {
    threadId: providerThreadId,
    cwd,
    providerAccountId,
  });
}

export async function migrateMonoCodexSession(input: {
  sessionId: string;
  threadId: string;
  cwd: string;
  providerAccountId?: string;
}): Promise<void> {
  const { path } = await resolveCodexBinaryImpl();
  await prepareCodexMonoContext({ ...input, path, migrationOnly: true });
}

/** Ephemeral context exists only while its app-server is alive. */
export function hasLiveCodexSession(
  sessionId: string,
  ephemeral?: boolean,
): boolean {
  const live = liveByThread.get(sessionId);
  return (
    !!live &&
    !live.rpc.isClosed &&
    (ephemeral === undefined || live.ephemeral === ephemeral)
  );
}

async function ensureLive(
  input: HarnessSessionInput,
  forTurn: boolean,
): Promise<Started> {
  const requested = nativeModelId(input.model);
  const checkModel = (rpc: JsonRpcClient) =>
    checkAccountModel(
      rpc,
      input.providerAccountId,
      requested,
      input.modelSettings?.reasoningEffort,
    );
  const existing = liveByThread.get(input.sessionId);
  const controlsAgents = input.controlsAgents === true;
  const ephemeral =
    input.ephemeral ??
    existing?.ephemeral ??
    resumeByThread.get(input.sessionId)?.ephemeral ??
    false;
  const codexStore =
    input.codexStore ??
    existing?.codexStore ??
    resumeByThread.get(input.sessionId)?.codexStore;
  if (
    existing &&
    existing.cwd === input.cwd &&
    sameProviderAccountId(
      existing.providerAccountId,
      input.providerAccountId,
    ) &&
    existing.controlsAgents === controlsAgents &&
    existing.ephemeral === ephemeral &&
    existing.codexStore === codexStore
  ) {
    existing.onEvent = input.onEvent;
    // Only turn/start supplies a model on an already open thread.
    const fallback = forTurn ? await checkModel(existing.rpc) : null;
    return { live: existing, fallback };
  }
  if (existing) {
    // Codex may retain the thread's sandbox network policy across turns.
    // Switch it when this session gains /operator access or loses agent
    // control, so its local CLI socket matches the current policy.
    if (
      existing.cwd !== input.cwd ||
      !sameProviderAccountId(
        existing.providerAccountId,
        input.providerAccountId,
      )
    ) {
      resumeByThread.delete(input.sessionId);
    }
    await stopCodexSession(input.sessionId);
  }

  const resume = resumeByThread.get(input.sessionId);
  const canResume =
    !ephemeral &&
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

  const { path } = await resolveCodexBinaryImpl();
  const store =
    codexStore === "mono"
      ? await prepareCodexMonoContext({
          sessionId: input.sessionId,
          path,
          cwd: input.cwd,
          providerAccountId: input.providerAccountId,
          threadId: canResume ? resume?.threadId : undefined,
        })
      : undefined;
  const storeConfig = store?.config;
  const liveRef: { current: Live | null } = { current: null };

  const rpc = new JsonRpcClient(
    input.sessionId,
    {
      onNotification: (method, params) => {
        const live = liveRef.current;
        if (!live) return;
        if (live.cancelled) {
          finishCancelledTurn(live, method, params);
          return;
        }
        if (live.muteUpdates) return;
        if (live.notificationQueue) {
          const turnGeneration = live.turnGeneration;
          const queued = live.notificationQueue
            .catch(() => undefined)
            .then(() => {
              if (turnGeneration !== live.turnGeneration) return;
              if (live.cancelled) {
                finishCancelledTurn(live, method, params);
                return;
              }
              if (live.muteUpdates || live.cancelled) {
                return;
              }
              return handleNotification(live, method, params);
            });
          trackNotificationQueue(
            live,
            queued.catch(() => undefined),
          );
          return;
        }
        const result = handleNotification(live, method, params);
        if (!result) return;
        trackNotificationQueue(
          live,
          result.catch(() => undefined),
        );
      },
      onRequest: (id, method, params) => {
        const live = liveRef.current;
        const turn = live?.turnDone;
        // The external clock can be requested before thread/start or resume
        // returns, so it must not depend on the live session being bound.
        const response =
          method === "currentTime/read"
            ? rpc.respond(id, { currentTimeAt: Math.floor(Date.now() / 1000) })
            : live
              ? handleServerRequest(live, id, method, params)
              : undefined;
        void response?.catch((error: unknown) => {
          if (live?.muteUpdates || (live && live.turnDone !== turn)) return;
          const failure =
            error instanceof Error ? error : new Error(String(error));
          if (live?.turnFailed) {
            live.turnFailed(failure);
          } else {
            (live?.onEvent ?? input.onEvent)({
              type: "session.error",
              message: failure.message,
            });
          }
        });
      },
    },
    { includeJsonrpc: false, label: "codex" },
  );

  startingRpcs.set(input.sessionId, rpc);
  watchChild(
    input.sessionId,
    (line) => rpc.pushLine(line),
    (code) => {
      rpc.close(new Error("Codex app-server exited"));
      liveByThread.delete(input.sessionId);
      const live = liveRef.current;
      if (!live?.muteUpdates) {
        (live?.onEvent ?? input.onEvent)({ type: "session.ended", code });
      }
      live?.turnFailed?.(new Error("Codex app-server exited"));
      if (live) {
        clearServerRequests(live);
        live.turnDone = null;
        live.turnFailed = null;
      }
    },
  );

  await spawnChild(
    input.sessionId,
    path,
    ["app-server"],
    input.cwd,
    {
      provider: "codex",
      id: input.providerAccountId ?? "default",
    },
    "codex",
    codexStore,
  );

  try {
    await rpc.request("initialize", {
      clientInfo: {
        name: "monocode",
        title: "MonoCode",
        version: "0.1.0",
      },
      capabilities: {
        // Required by collaborationMode (including Plan); currentTime/read is
        // handled above even while the thread is starting or resuming.
        experimentalApi: true,
      },
    });
    await rpc.notify("initialized", undefined);
    if (store?.hasThread && canResume && resume) {
      await restoreMonoCodexAgentState(
        input.providerAccountId,
        resume.threadId,
      );
    }

    // Share the decision with turn/start, including a failed or timed-out lookup.
    const fallback = await checkModel(rpc);
    const model = fallback?.model ?? requested;
    const serviceTier = input.modelSettings?.serviceTier;

    let threadId: string | undefined;
    let didResume = false;

    if (canResume && resume) {
      try {
        const params = buildThreadStartParams({
          cwd: input.cwd,
          runtimeMode: input.runtimeMode,
          controlsAgents: input.controlsAgents,
          dangerGuard: dangerGuarded(input.sessionId),
          model,
          serviceTier,
        });
        const opened = await rpc.request<{ thread?: { id?: string } }>(
          "thread/resume",
          {
            threadId: resume.threadId,
            ...params,
            ...(storeConfig
              ? {
                  config: {
                    ...storeConfig,
                    ...(params.config as Record<string, unknown> | undefined),
                  },
                }
              : {}),
          },
        );
        threadId = opened.thread?.id ?? resume.threadId;
        didResume = true;
      } catch (error) {
        if (store?.hasThread)
          throw new Error(
            "The saved Mono Codex context could not be resumed. Retry to keep its saved context.",
          );
        if (!isRecoverableThreadResumeError(error)) throw error;
        threadId = undefined;
      }
    }

    if (!threadId) {
      const params = buildThreadStartParams({
        cwd: input.cwd,
        runtimeMode: input.runtimeMode,
        controlsAgents: input.controlsAgents,
        dangerGuard: dangerGuarded(input.sessionId),
        model,
        serviceTier,
      });
      const opened = await rpc.request<{ thread?: { id?: string } }>(
        "thread/start",
        {
          ...params,
          ...(storeConfig
            ? {
                config: {
                  ...storeConfig,
                  ...(params.config as Record<string, unknown> | undefined),
                },
              }
            : {}),
          ...(ephemeral ? { ephemeral: true } : {}),
        },
      );
      threadId = opened.thread?.id?.trim();
    }

    if (!threadId) throw new Error("Codex did not return a thread id");

    const live: Live = {
      rpc,
      threadId,
      cwd: input.cwd,
      providerAccountId: input.providerAccountId,
      controlsAgents,
      ephemeral,
      codexStore,
      runtimeMode: input.runtimeMode,
      dangerGuard: dangerGuarded(input.sessionId),
      planning: input.intent === "plan",
      onEvent: input.onEvent,
      approvals: new Map(),
      questions: new Map(),
      visibleQuestionId: null,
      nextApprovalUiId: 1,
      cancelled: false,
      muteUpdates: didResume,
      activeTurnId: null,
      turns: Promise.resolve(),
      turnDone: null,
      turnFailed: null,
      turnEndPending: false,
      emittedAssistantByItem: new Map(),
      emittedReasoningByItem: new Map(),
      emittedGeneratedImages: new Set(),
      emittedAsyncQuestions: new Set(),
      turnGeneration: 0,
      notificationQueue: null,
      subagentThreads: new Map(),
      pendingSubagent: new Map(),
      openAgentRows: new Map(),
      rateLimits: new Map(),
      usageLimited: false,
      turnUsage: { turn: {} },
    };
    liveRef.current = live;
    liveByThread.set(input.sessionId, live);
    resumeByThread.set(input.sessionId, {
      threadId,
      cwd: input.cwd,
      providerAccountId: input.providerAccountId,
      ephemeral,
      codexStore,
    });
    live.onEvent({
      type: "session.providerBound",
      providerSessionId: threadId,
    });
    live.onEvent({ type: "session.started" });
    return { live, fallback };
  } catch (error) {
    rpc.close(error instanceof Error ? error : new Error(String(error)));
    await stopCodexSession(input.sessionId);
    throw error;
  } finally {
    if (startingRpcs.get(input.sessionId) === rpc) {
      startingRpcs.delete(input.sessionId);
    }
  }
}

/** Exported for tests. */
export function __codexTestReset(): void {
  clearAccountModelCache();
  liveByThread.clear();
  resumeByThread.clear();
  cancelledThreads.clear();
  startingThreads.clear();
  startingRpcs.clear();
}

export function __codexTestResumeMap(): Map<string, Resume> {
  return resumeByThread;
}

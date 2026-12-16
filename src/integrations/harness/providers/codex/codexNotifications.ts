import {
  questionPromptTitle,
  type UserQuestionReply,
} from "../../../../features/sessions/model/userQuestion";
import {
  exhaustedWindowResetAt,
  parseCodexRateLimits,
} from "../../../../features/providers/model/rateLimits";
import type { HarnessEvent } from "../../core/types";
import { snapshotRemainder } from "../../core/streamText";
import {
  deleteGeneratedImages,
  saveGeneratedImage,
} from "../../../../platform/tauri/fs";
import {
  addCodexTurnUsage,
  asRecord,
  codexSubagentStates,
  codexSubagentThreadIds,
  mapCodexNotification,
  mapCodexSubagentSteps,
  stringField,
  takeCodexTurnUsage,
} from "./codexProtocol";
import { codexAsyncQuestions } from "./codexQuestions";
import {
  clearServerRequests,
  showNextQuestion,
  type Live,
} from "./codexTurnState";

/**
 * Every finished turn id, kept for the connection's lifetime: a late frame can
 * name any old turn, and a capped list would let an evicted one end a new turn.
 * Ids are short and die with the connection.
 */
const completedTurns = new WeakMap<Live, Set<string>>();

function rememberCompleted(
  live: Live,
  turnId: string | null | undefined,
): void {
  if (!turnId) return;
  const completed = completedTurns.get(live) ?? new Set<string>();
  completed.add(turnId);
  completedTurns.set(live, completed);
}

export function finishCancelledTurn(
  live: Live,
  method: string,
  params: unknown,
): void {
  if (!live.turnDone) return;
  if (method !== "turn/completed" && method !== "turn/aborted") return;
  const rec = asRecord(params);
  const threadId = stringField(rec, "threadId");
  const turnId =
    stringField(asRecord(rec?.turn), "id") ?? stringField(rec, "turnId");
  if (threadId && threadId !== live.threadId) return;
  if (turnId && completedTurns.get(live)?.has(turnId)) return;
  if (turnId && live.activeTurnId && turnId !== live.activeTurnId) return;
  const result = mapCodexNotification(method, params).turnCompleted;
  if (!result) return;
  rememberCompleted(live, turnId);
  live.onTurnResult?.(result);
  finishActiveTurn(live, [
    { type: "message.completed" },
    { type: "reasoning.completed" },
  ]);
}

export function handleNotification(
  live: Live,
  method: string,
  params: unknown,
): void | Promise<void> {
  if (live.muteUpdates || live.cancelled) return;
  const rec = asRecord(params);
  if (method === "serverRequest/resolved") {
    for (const pending of live.approvals.values()) {
      if (
        pending.rpcId === rec?.requestId &&
        pending.threadId === rec?.threadId
      )
        pending.resolve("cancelled");
    }
    for (const pending of live.questions.values()) {
      if (
        pending.rpcId === rec?.requestId &&
        pending.threadId === rec?.threadId
      )
        pending.resolve("cancelled");
    }
    return;
  }
  // Child threads share this connection. Their lifecycle must not touch the
  // parent's turn or clear its approvals, but what they do is the inside of a
  // subagent — mirror it onto the row that spawned them.
  const threadId =
    stringField(rec, "threadId") ??
    (method === "thread/started"
      ? stringField(asRecord(rec?.thread), "id")
      : undefined);
  if (threadId && threadId !== live.threadId) {
    return handleSubagentNotification(live, threadId, method, params);
  }
  const turnId =
    stringField(rec, "turnId") ?? stringField(asRecord(rec?.turn), "id");
  if (turnId) {
    const completed = completedTurns.get(live) ?? new Set<string>();
    if (
      completed.has(turnId) ||
      (live.activeTurnId && live.activeTurnId !== turnId)
    ) {
      return;
    }
    if (method === "turn/completed" || method === "turn/aborted") {
      rememberCompleted(live, turnId);
    }
  }
  // A Codex turn is a sequence of items. Completing an agentMessage does not
  // mean the turn is over — more tools and messages can still arrive. Only
  // turn/completed (and turn/aborted) settle sendCodexTurn, which is what the
  // UI uses for busy / stop / "Working for".
  const mapped = mapCodexNotification(method, params);
  if (mapped.diagnostic) {
    console.debug(
      `[monocode] codex ${live.threadId} ${method}`,
      mapped.diagnostic,
    );
  }
  // Codex describes one spawned agent through more than one item type. The
  // first row to name a child thread owns it; a later item for the same thread
  // would otherwise stand up a second agent that never does anything.
  const duplicate = bindSubagentThreads(live, method, rec);
  const snapshot = method === "item/completed";
  const itemId = snapshot
    ? stringField(asRecord(rec?.item), "id")
    : stringField(rec, "itemId");
  let pending: Promise<void> | undefined;
  for (const event of mapped.events) {
    if (duplicate && duplicateAgentRow(event)) continue;
    if (event.type === "image.generated") {
      if (live.emittedGeneratedImages.has(event.itemId)) continue;
      live.emittedGeneratedImages.add(event.itemId);
      if ("data" in event) {
        const save = () => materializeGeneratedImage(live, event);
        pending = pending ? pending.then(save) : save();
        continue;
      }
      live.onEvent(event);
      continue;
    }
    trackAgentRow(live, event);
    if (event.type === "message.delta") {
      publishCodexText(live, "assistant", event.text, snapshot, itemId);
      continue;
    }
    if (event.type === "reasoning.delta") {
      publishCodexText(live, "reasoning", event.text, snapshot, itemId);
      continue;
    }
    live.onEvent(event);
  }
  // A resumed thread can replay an earlier turn's reading; count only this turn's.
  // Accumulate every request here and emit one `turn.metrics` when the turn ends
  // so session totals do not double-count multi-request turns.
  const usageTurnId = stringField(rec, "turnId");
  if (
    method === "thread/tokenUsage/updated" &&
    (!usageTurnId || usageTurnId === live.activeTurnId)
  ) {
    addCodexTurnUsage(live.turnUsage, params);
  }
  if (method === "item/completed") showCodexAsyncQuestion(live, rec);
  // Metadata and steps can arrive before the spawn. Create its row first.
  let replay: Promise<void> | undefined;
  for (const childId of codexSubagentThreadIds(asRecord(rec?.item) ?? {})) {
    const owner = live.subagentThreads.get(childId);
    if (!owner) continue;
    const backlog = live.pendingSubagent.get(childId);
    live.pendingSubagent.delete(childId);
    for (const pendingStep of backlog ?? []) {
      const emit = () =>
        emitSubagentSteps(live, owner, pendingStep.method, pendingStep.params);
      if (replay) {
        replay = replay.then(emit);
      } else {
        const result = emit();
        if (result) replay = result;
      }
    }
  }
  const finish = () => {
    settleSubagentRows(live, rec);
    if (mapped.rateLimits) noteRateLimits(live, mapped.rateLimits);
    if (mapped.usageLimited) live.usageLimited = true;
    if (mapped.activeTurnId !== undefined) {
      live.activeTurnId = mapped.activeTurnId;
    }
    if (mapped.turnCompleted) {
      // Report the limit before the turn settles so queued follow-ups hold.
      if (live.usageLimited && !live.cancelled) {
        const resetsAt = usageLimitResetAt(live);
        live.onEvent({
          type: "usage.limited",
          ...(resetsAt != null ? { resetsAt } : {}),
        });
      }
      live.usageLimited = false;
      flushCodexTurnUsage(live);
      live.onTurnResult?.(mapped.turnCompleted);
      finishActiveTurn(live);
    }
  };
  const afterImages = () => {
    if (live.muteUpdates || live.cancelled) return;
    if (replay) return replay.then(finish);
    finish();
  };
  if (pending) return pending.then(afterImages);
  return afterImages();
}

function showCodexAsyncQuestion(
  live: Live,
  rec: Record<string, unknown> | null,
): void {
  const item = asRecord(rec?.item);
  const itemId = stringField(item, "id");
  const turnId = stringField(rec, "turnId") ?? live.activeTurnId;
  if (
    !itemId ||
    !turnId ||
    turnId !== live.activeTurnId ||
    live.emittedAsyncQuestions.has(itemId)
  )
    return;
  let questions;
  try {
    questions = codexAsyncQuestions(item);
  } catch (error) {
    live.onEvent({
      type: "status",
      text: error instanceof Error ? error.message : String(error),
    });
    return;
  }
  if (!questions.length) return;
  live.emittedAsyncQuestions.add(itemId);
  const uiId = live.nextApprovalUiId++;
  const event: Extract<HarnessEvent, { type: "question.asked" }> = {
    type: "question.asked",
    requestId: uiId,
    title: questionPromptTitle(questions),
    questions,
    callId: itemId,
  };
  const outcome = new Promise<UserQuestionReply | "cancelled">((resolve) => {
    live.questions.set(uiId, {
      rpcId: null,
      threadId: live.threadId,
      turnId,
      event,
      isBlocking: false,
      resolve,
    });
  }).finally(() => {
    clearTimeout(live.questions.get(uiId)?.timer);
    live.questions.delete(uiId);
  });
  showNextQuestion(live);
  void outcome.then((reply) => {
    live.onEvent({
      type: "question.resolved",
      requestId: uiId,
      decision:
        reply === "cancelled"
          ? "cancelled"
          : reply.kind === "answered"
            ? "answered"
            : "skipped",
    });
    showNextQuestion(live);
  });
}

async function materializeGeneratedImage(
  live: Live,
  event: Extract<HarnessEvent, { type: "image.generated"; data: string }>,
): Promise<void> {
  const turnGeneration = live.turnGeneration;
  try {
    const asset = await saveGeneratedImage({
      data: event.data,
      name: event.name,
    });
    if (
      live.cancelled ||
      live.muteUpdates ||
      turnGeneration !== live.turnGeneration
    ) {
      void deleteGeneratedImages([asset.path]).catch(() => undefined);
      return;
    }
    live.onEvent({
      type: "image.generated",
      itemId: event.itemId,
      path: asset.path,
      name: event.name,
      mimeType: asset.mimeType,
      size: asset.size,
      ...(event.alt ? { alt: event.alt } : {}),
    });
  } catch (cause) {
    if (
      live.cancelled ||
      live.muteUpdates ||
      turnGeneration !== live.turnGeneration
    ) {
      return;
    }
    live.onEvent({
      type: "session.error",
      message: `Could not save generated image: ${
        cause instanceof Error ? cause.message : String(cause)
      }`,
    });
  }
}

/** Rate-limit updates are sparse: a missing window keeps its last reading. */
function noteRateLimits(live: Live, update: Record<string, unknown>): void {
  const id = stringField(update, "limitId") ?? "";
  const current = live.rateLimits.get(id) ?? {};
  live.rateLimits.set(id, {
    primary: update.primary ?? current.primary,
    secondary: update.secondary ?? current.secondary,
  });
}

function usageLimitResetAt(live: Live): number | null {
  let latest: number | null = null;
  for (const windows of live.rateLimits.values()) {
    const resetsAt = exhaustedWindowResetAt(parseCodexRateLimits(windows));
    if (resetsAt != null) latest = Math.max(latest ?? 0, resetsAt);
  }
  return latest;
}

/**
 * How many notifications a not-yet-identified child thread may bank. Codex can
 * stream a subagent's first calls before the spawn item reports which thread it
 * created, and those calls are the most interesting ones — but an unrecognised
 * thread must not be able to grow this without bound.
 */
const MAX_PENDING_SUBAGENT = 64;

/**
 * Learns which agent row a child thread belongs to.
 * Returns true when every thread this item names already belongs to another
 * row, which makes the item a second description of an agent we already show.
 */
function bindSubagentThreads(
  live: Live,
  method: string,
  rec: Record<string, unknown> | null,
): boolean {
  if (method !== "item/started" && method !== "item/completed") return false;
  const item = asRecord(rec?.item);
  if (!item) return false;
  const itemType = stringField(item, "type") ?? "";
  if (itemType !== "subAgentActivity" && itemType !== "collabAgentToolCall") {
    return false;
  }
  const callId = stringField(item, "id");
  if (!callId) return false;
  const children = codexSubagentThreadIds(item).filter(
    (childId) => childId !== live.threadId,
  );
  let claimed = 0;
  for (const childId of children) {
    const owner = live.subagentThreads.get(childId);
    if (owner) {
      const model = stringField(item, "model");
      if (model && item.tool === "spawnAgent")
        live.onEvent({
          type: "tool.updated",
          callId: owner,
          kind: "agent",
          agentModel: model,
        });
      if (owner !== callId) claimed += 1;
      continue;
    }
    live.subagentThreads.set(childId, callId);
  }
  return children.length > 0 && claimed === children.length;
}

/**
 * An agent row for a child thread another row already owns. A failure still
 * gets its row — the reason a run died is the one thing worth a line of its
 * own — but a duplicate "running" or "done" is just noise.
 */
function duplicateAgentRow(event: HarnessEvent): boolean {
  if (event.type !== "tool.started" && event.type !== "tool.updated") {
    return false;
  }
  return event.kind === "agent" && event.status !== "failed";
}

/**
 * A child thread's notification. Until the spawn item says which row the thread
 * belongs to, keep it: dropping it loses the opening moves of the run.
 */
function handleSubagentNotification(
  live: Live,
  threadId: string,
  method: string,
  params: unknown,
): void | Promise<void> {
  const callId = live.subagentThreads.get(threadId);
  if (callId) {
    return emitSubagentSteps(live, callId, method, params);
  }
  if (!live.activeTurnId) return;
  if (
    method !== "item/started" &&
    method !== "item/completed" &&
    method !== "thread/started"
  )
    return;
  const backlog = live.pendingSubagent.get(threadId) ?? [];
  if (backlog.length >= MAX_PENDING_SUBAGENT) return;
  backlog.push({ method, params });
  live.pendingSubagent.set(threadId, backlog);
}

function emitSubagentSteps(
  live: Live,
  callId: string,
  method: string,
  params: unknown,
): void | Promise<void> {
  const image = mapCodexNotification(method, params).events.find(
    (event): event is Extract<HarnessEvent, { type: "image.generated" }> =>
      event.type === "image.generated",
  );
  if (image) {
    if (live.emittedGeneratedImages.has(image.itemId)) return;
    live.emittedGeneratedImages.add(image.itemId);
    if ("data" in image) return materializeGeneratedImage(live, image);
    live.onEvent(image);
    return;
  }
  for (const event of mapCodexSubagentSteps(callId, method, params)) {
    live.onEvent(event);
  }
}

/** Remembers an agent row while it runs, so the turn can close it out. */
function trackAgentRow(live: Live, event: HarnessEvent): void {
  if (event.type !== "tool.started" && event.type !== "tool.updated") return;
  if (event.kind !== "agent") return;
  if (event.status === "in_progress" || event.status === "pending") {
    live.openAgentRows.set(event.callId, event.title ?? "Subagent");
    return;
  }
  live.openAgentRows.delete(event.callId);
}

/**
 * Settles spawned agents from the per-agent state a collab item reports. The
 * spawn call returns immediately; this is the first word on whether the agent
 * it started actually finished.
 */
function settleSubagentRows(
  live: Live,
  rec: Record<string, unknown> | null,
): void {
  const item = asRecord(rec?.item);
  if (!item) return;
  for (const state of codexSubagentStates(item)) {
    const callId = live.subagentThreads.get(state.threadId);
    const title = callId ? live.openAgentRows.get(callId) : undefined;
    if (!callId || !title) continue;
    live.openAgentRows.delete(callId);
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: state.status,
      ...(state.message ? { detail: state.message } : {}),
    });
  }
}

/**
 * A turn cannot end with an agent still working. Codex does not always report
 * a closing state for every child, and a row left running would hop forever.
 */
function closeOpenAgentRows(live: Live): void {
  for (const [callId, title] of live.openAgentRows) {
    live.onEvent({
      type: "tool.updated",
      callId,
      title,
      kind: "agent",
      status: "completed",
    });
  }
  live.openAgentRows.clear();
}

function publishCodexText(
  live: Live,
  role: "assistant" | "reasoning",
  text: string,
  snapshot: boolean,
  itemId: string | undefined,
): void {
  const emitted =
    role === "assistant"
      ? live.emittedAssistantByItem
      : live.emittedReasoningByItem;
  // Keep id-less notifications compatible without mixing them into known items.
  const key = itemId ?? "";
  const already = emitted.get(key) ?? "";
  const emit = snapshot ? snapshotRemainder(already, text) : text;
  if (!emit) return;
  // These are deltas (or a snapshot's missing suffix), so repeated tokens count.
  // Retain completed items until the turn ends to ignore repeated completions.
  emitted.set(key, already + emit);
  if (role === "assistant") {
    live.onEvent({ type: "message.delta", text: emit });
    return;
  }
  live.onEvent({ type: "reasoning.delta", text: emit });
}

function flushCodexTurnUsage(live: Live): void {
  const metrics = takeCodexTurnUsage(live.turnUsage);
  // A stopped turn mutes its transcript, but its tokens were still spent.
  if (metrics) {
    live.onEvent({ type: "turn.metrics", ...metrics, final: true });
  }
}

export function finishActiveTurn(
  live: Live,
  extraEvents: HarnessEvent[] = [],
): void {
  flushCodexTurnUsage(live);
  rememberCompleted(live, live.activeTurnId);
  clearServerRequests(live);
  closeOpenAgentRows(live);
  live.turnEndPending = false;
  live.turnGeneration += 1;
  live.notificationQueue = null;
  live.activeTurnId = null;
  live.emittedAssistantByItem.clear();
  live.emittedReasoningByItem.clear();
  live.emittedGeneratedImages.clear();
  live.emittedAsyncQuestions.clear();
  live.subagentThreads.clear();
  live.pendingSubagent.clear();
  for (const event of extraEvents) {
    live.onEvent(event);
  }
  const done = live.turnDone;
  const failed = live.turnFailed;
  live.turnDone = null;
  live.turnFailed = null;
  if (done) {
    done();
    return;
  }
  if (!failed) {
    live.turnEndPending = true;
  }
}

export function settlePendingTurn(live: Live): void {
  if (!live.turnEndPending || !live.turnDone) return;
  finishActiveTurn(live);
}

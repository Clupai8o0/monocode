import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { readFileSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { renameHostWorktreeBranch, resolveHostWorktree } from "./git-worktrees";
import {
  appendSteerUser,
  applyHarnessEvent,
  stopStreaming,
} from "../src/integrations/harness/core/apply";
import { resolveModel } from "../src/features/sessions/model/models";
import { BACKGROUND_CONTINUE_PROMPT, backgroundStoppedNote, CONTINUE_PROMPT } from "../src/features/sessions/model/inFlight";
import { addedAgent, isAddedHarness } from "../src/features/sessions/model/addedAgents";
import { acpHostProvider } from "../src/integrations/harness/providers/acp/acpAdapter";
import { MISSING_AGENT } from "./process";
import { applyModelRunOp, type ModelRunOp } from "../src/features/sessions/model/modelRuns";
import { runningWork } from "../src/features/phoneHub/model/running";
import { composeNoteMessage, noteCardMeta } from "../src/features/notes/notes";
import { handoffTurnCard, wrapHandoffPrompt } from "../src/features/sessions/model/handoff";
import { isVisionImage } from "../src/features/sessions/model/attachments";
import {
  TurnNotReadyError,
  type HarnessEvent,
  type HarnessSessionInput,
  type SendTurnInput,
} from "../src/integrations/harness/core/types";
import {
  harnessLabel,
  RUNTIME_MODES,
  isKnownHarness,
  canReplaceSessionTitle,
  formatSessionTitle,
  titleFromPrompt,
  type Attachment,
  type ModelRun,
  type QueuedMessage,
  type Session,
} from "../src/features/sessions/model/session";
import { namedWorktreeBranch } from "../src/features/source-control/model/worktrees";
import {
  canDispatchQueuedHead,
  dequeueQueuedMessage,
  editQueuedMessage,
  moveQueuedMessage,
  needsOwnTurn,
  pausedForRowErrors,
  queueEditError,
  queuedHead,
  STEER_GRACE_MS,
  UNCONFIRMED,
  validQueueText,
} from "../src/features/sessions/model/messageQueue";
import {
  hostInterruptedMessage,
  HOST_ACCOUNT_ID,
  movedMessage,
  isRemoteProvider,
  type HostBoot,
  type HostStopReason,
  type HostWake,
  type HostCommand,
  type HostProject,
  type PublishReceipt,
  type HostSession,
  type HostSessionSummary,
  type CommandReceipt,
  type RemoteProvider,
  type SessionWatchParams,
  type SessionWatchResult,
} from "../src/features/connections/model/protocol";
import type { HostProvider } from "./providers";
import { HostStore, summary } from "./store";
import { SecretResolver } from "./secrets";
import { PhonePush, type PushSender } from "./push";
import type { GooglePost } from "./push-google";
import { MAX_REMOTE_ATTACHMENT_BYTES, parseRemoteAttachments, resolveAttachments, sweepUploads } from "./attachments";
import { SessionWatches } from "./session-watch";
import { NodeMirror, readLooks, withoutClients } from "./node-mirror";
import { BackgroundWork, type ProviderTurn } from "./background-work";
import { accountEnv } from "./accounts";
import { checkout, fromHome, PhoneAccess, real } from "./access";
import { EngineControl, type EngineControlOptions } from "./orchestration";
import { ProjectSources } from "./project-sources";
import { Terminals } from "./terminals";
import { Tunnels } from "./tunnels";
import { runReviewText } from "./orchestration-review";
import { leadError } from "../src/features/orchestration/model/orchestration";
import type { TextPromptInput } from "../src/integrations/harness/core/registry";
import { isClientPath } from "../src/features/sync/model/projectKeys";
import type { QuickLaunch } from "../src/features/quick-composer/model/quickComposer";
import { addHandback, handbackFromWorker } from "../src/features/sessions/model/sessionHandback";

// Streamed output is written in batches. Anything a user may need to act on
// (approvals, questions, errors, completion) is written immediately.
const FLUSH_MS = 120;
const BATCHED = new Set<string>([
  "message.delta",
  "reasoning.delta",
  "tool.updated",
  "agent.step",
  "status",
]);

const text = (value: unknown, label: string, max = 128): string => {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    value.length > max ||
    value.includes("\0")
  )
    throw new Error(`Invalid ${label}`);
  return value;
};

function modelSettings(value: unknown): Record<string, string> {
  if (value == null) return {};
  if (!value || typeof value !== "object" || Array.isArray(value))
    throw new Error("Invalid model settings");
  const entries = Object.entries(value);
  if (
    entries.length > 20 ||
    entries.some(
      ([key, setting]) =>
        !/^[a-zA-Z][a-zA-Z0-9]{0,63}$/.test(key) ||
        typeof setting !== "string" ||
        setting.length > 128 ||
        setting.includes("\0"),
    )
  )
    throw new Error("Invalid model settings");
  return Object.fromEntries(entries) as Record<string, string>;
}

function accountId(value: unknown): string {
  if (typeof value !== "string" || !HOST_ACCOUNT_ID.test(value)) {
    throw new Error("Invalid account ID");
  }
  return value;
}

export function parseCommand(input: unknown): HostCommand {
  return parseRequest(input);
}

function parseRequest(input: unknown, queued?: QueuedMessage): HostCommand {
  if (!input || typeof input !== "object" || Array.isArray(input))
    throw new Error("Invalid command");
  const v = input as Record<string, unknown>;
  const commandId = text(v.commandId, "command ID");
  if (v.type === "create") {
    if (
      !isRemoteProvider(v.harness) ||
      !RUNTIME_MODES.includes(v.runtimeMode as never)
    )
      throw new Error("Invalid provider or permission mode");
    if (
      v.autoWorktreeBranch !== undefined &&
      (v.worktreeCwd === undefined ||
        typeof v.autoWorktreeBranch !== "string" ||
        !/^mc\/[a-z0-9]{8}$/.test(v.autoWorktreeBranch))
    )
      throw new Error("Invalid automatically created worktree branch");
    let orchestrate: Extract<HostCommand, { type: "create" }>["orchestrate"];
    if (v.orchestrate !== undefined) {
      const settings = v.orchestrate as Record<string, unknown> | null;
      if (!settings || typeof settings !== "object" || Array.isArray(settings) ||
        Object.keys(settings).some((key) => !["allowedHarnesses", "maxWorkers"].includes(key)) ||
        (settings.maxWorkers !== undefined && (!Number.isInteger(settings.maxWorkers) || Number(settings.maxWorkers) < 1 || Number(settings.maxWorkers) > 4)) ||
        (settings.allowedHarnesses !== undefined && (!Array.isArray(settings.allowedHarnesses) || !settings.allowedHarnesses.length ||
          settings.allowedHarnesses.some((id) => !isKnownHarness(id))))) {
        throw new Error("Invalid orchestration settings");
      }
      orchestrate = {
        ...(settings.maxWorkers !== undefined ? { maxWorkers: Number(settings.maxWorkers) } : {}),
        ...(settings.allowedHarnesses !== undefined ? { allowedHarnesses: [...new Set(settings.allowedHarnesses as Session["harness"][])] } : {}),
      };
    }
    return {
      type: "create",
      commandId,
      projectId: text(v.projectId, "project ID"),
      ...(v.worktreeCwd !== undefined
        ? { worktreeCwd: text(v.worktreeCwd, "working copy", 4096) }
        : {}),
      ...(v.autoWorktreeBranch !== undefined
        ? { autoWorktreeBranch: v.autoWorktreeBranch as string }
        : {}),
      harness: v.harness,
      ...(v.accountId !== undefined ? { accountId: accountId(v.accountId) } : {}),
      model: text(v.model, "model", 200),
      ...(v.modelSettings !== undefined
        ? { modelSettings: modelSettings(v.modelSettings) }
        : {}),
      runtimeMode: v.runtimeMode as Session["runtimeMode"],
      ...(orchestrate ? { orchestrate } : {}),
    };
  }
  const sessionId = text(v.sessionId, "session ID");
  if (v.type === "configure") {
    if (!RUNTIME_MODES.includes(v.runtimeMode as never))
      throw new Error("Invalid permission mode");
    return {
      type: "configure",
      commandId,
      sessionId,
      ...(v.accountId !== undefined ? { accountId: accountId(v.accountId) } : {}),
      model: text(v.model, "model", 200),
      modelSettings: modelSettings(v.modelSettings),
      runtimeMode: v.runtimeMode as Session["runtimeMode"],
    };
  }
  if (v.type === "retire") {
    if (!v.movedTo || typeof v.movedTo !== "object" || Array.isArray(v.movedTo)) {
      throw new Error("Invalid move destination");
    }
    const move = v.movedTo as Record<string, unknown>;
    if (!Number.isSafeInteger(move.at)) {
      throw new Error("Invalid move timestamp");
    }
    return {
      type: "retire", commandId, sessionId,
      movedTo: {
        machine: text(move.machine, "move machine", 200),
        machineId: text(move.machineId, "move machine ID", 200),
        sessionId: text(move.sessionId, "move session ID", 200),
        at: move.at as number,
        ...(move.branch !== undefined ? { branch: text(move.branch, "move branch", 255) } : {}),
      },
    };
  }
  if (v.type === "compact") return { type: "compact", commandId, sessionId };
  if (v.type === "sendQueued" || v.type === "moveQueued" || v.type === "removeQueued" || v.type === "editQueued") {
    const messageId = text(v.messageId, "message ID", 200);
    if (v.type === "editQueued") {
      if (!validQueueText(v.text)) throw new Error("Invalid prompt");
      return { type: v.type, commandId, sessionId, messageId, text: v.text };
    }
    return { type: v.type, commandId, sessionId, messageId };
  }
  if (v.type === "send" || v.type === "draft") {
    const attachments = parseRemoteAttachments(v.attachments);
    if (
      typeof v.text !== "string" ||
      v.text.length > 256_000 ||
      v.text.includes("\0") ||
      (!v.text.trim() &&
        attachments.length === 0 &&
        !queued?.noteCard && !queued?.handoffCard &&
        !(v.type === "send" && v.draftBlockId !== undefined))
    )
      throw new Error("Invalid prompt");
    if (
      v.type === "send" &&
      v.intent !== undefined &&
      !["default", "plan", "build"].includes(String(v.intent))
    )
      throw new Error("Invalid turn intent");
    if (
      v.planBlockId !== undefined &&
      (v.type !== "send" || v.intent !== "build")
    )
      throw new Error("Invalid plan build");
    return {
      type: v.type,
      commandId,
      sessionId,
      text: v.text,
      ...(attachments.length ? { attachments } : {}),
      ...(v.type === "send" && v.intent
        ? { intent: v.intent as "default" | "plan" | "build" }
        : {}),
      ...(v.type === "send" && v.draftBlockId !== undefined
        ? { draftBlockId: text(v.draftBlockId, "draft block ID") }
        : {}),
      ...(v.type === "send" && v.planBlockId !== undefined
        ? { planBlockId: text(v.planBlockId, "plan block ID") }
        : {}),
      ...(v.type === "send" && v.keepDraft === true ? { keepDraft: true } : {}),
    };
  }
  if (v.type === "removeDraft")
    return {
      type: "removeDraft",
      commandId,
      sessionId,
      draftBlockId: text(v.draftBlockId, "draft block ID"),
    };
  const runId = text(v.runId, "run ID");
  if (v.type === "cancel")
    return { type: "cancel", commandId, sessionId, runId };
  if (!Number.isSafeInteger(v.requestId) || Number(v.requestId) < 0)
    throw new Error("Invalid request ID");
  const requestId = Number(v.requestId);
  if (v.type === "approve" && (v.decision === "allow" || v.decision === "deny"))
    return {
      type: "approve",
      commandId,
      sessionId,
      runId,
      requestId,
      decision: v.decision,
    };
  if (v.type === "answer") {
    const reply = v.reply as
      { kind?: string; answers?: unknown; custom?: unknown } | undefined;
    if (reply?.kind === "skipped")
      return {
        type: "answer",
        commandId,
        sessionId,
        runId,
        requestId,
        reply: { kind: "skipped" },
      };
    if (
      reply?.kind === "answered" &&
      reply.answers &&
      typeof reply.answers === "object" &&
      !Array.isArray(reply.answers)
    ) {
      const entries = Object.entries(reply.answers);
      if (
        entries.length > 50 ||
        entries.some(
          ([key, value]) =>
            key.length > 200 ||
            !Array.isArray(value) ||
            value.length > 50 ||
            value.some((x) => typeof x !== "string" || x.length > 10_000),
        )
      )
        throw new Error("Invalid question answers");
      if (
        reply.custom != null &&
        (typeof reply.custom !== "object" ||
          Array.isArray(reply.custom) ||
          Object.values(reply.custom).some(
            (x) => typeof x !== "string" || x.length > 10_000,
          ))
      )
        throw new Error("Invalid custom answers");
      return {
        type: "answer",
        commandId,
        sessionId,
        runId,
        requestId,
        reply: {
          kind: "answered",
          answers: Object.fromEntries(entries),
          ...(reply.custom
            ? { custom: reply.custom as Record<string, string> }
            : {}),
        },
      };
    }
  }
  throw new Error("Unsupported command");
}

function prepareAttachments(files: Attachment[]): Attachment[] {
  return files.map(file =>
    isVisionImage(file.mimeType) && file.path && file.size <= MAX_REMOTE_ATTACHMENT_BYTES
      ? { ...file, data: readFileSync(file.path).toString("base64") }
      : file,
  );
}

function waitingMessage(session: Session, id: string): QueuedMessage {
  const message = session.queuedMessages?.find(row => row.id === id);
  if (!message) throw new Error("This message was already sent or removed");
  return message;
}

function moveQueued(session: Session, message: QueuedMessage, index: number | "up"): Session {
  return { ...session, queuedMessages: moveQueuedMessage(session.queuedMessages!, message, index) };
}

function queuedPrompt({ text, noteCard, handoffCard }: QueuedMessage) {
  const prompt = noteCard ? composeNoteMessage(noteCard, text) : text;
  return handoffCard ? wrapHandoffPrompt(handoffCard.brief, handoffCard.from, prompt) : prompt;
}

function queuedCards({ noteCard, handoffCard }: QueuedMessage) {
  return {
    ...(noteCard ? { noteCard: noteCardMeta(noteCard) } : {}),
    ...(handoffCard ? { secondOpinion: handoffTurnCard(handoffCard) } : {}),
  };
}

function queuedSend(sessionId: string, message: QueuedMessage, commandId: string) {
  return parseRequest({
    type: "send",
    commandId,
    sessionId,
    text: message.text,
    // Only the refs cross the command boundary. The queue owns the host paths.
    attachments: message.attachments.map(({ id, name, mimeType, kind, size }) => ({ id, name, mimeType, kind, size })),
    intent: message.intent,
  }, message);
}

type ActiveTurn = {
  runId: string;
  /** The agent ended its turn; what is left is settling it. */
  sendEnded?: boolean;
  /** The agent had the message and ended it well. Woken turns have none to lose. */
  delivered: boolean;
  /** What the host's stop cut off: work on a message, or a job's work after one. */
  cutShort?: "message" | "job";
  /** Continues what a background job would have woken the agent for. */
  wake?: HostWake;
  /** First transcript index for a turn that has no user prompt. */
  providerStart?: number;
  joined: ProviderTurn[];
  stopping?: Promise<void>;
  done: Promise<void>;
  cancelled: boolean;
  persistenceFailed: boolean;
  error?: string;
  acceptingSteers: boolean;
  steers: Map<string, Promise<void>>;
  missedSteers: Map<string, number>;
};

function listKey(value: HostSessionSummary): string {
  // The line changes all the time while a chat runs.
  const { revision: _revision, updatedAt: _updatedAt, line: _line, ...rest } = value;
  return JSON.stringify(rest);
}

/** Whether a chat works in the checkout that `folder` is in. */
function sameCheckout(chat: { cwd?: string; worktreeCwd?: string | null }, folder: string): boolean {
  const at = chat.worktreeCwd ?? chat.cwd;
  if (!at) return true;
  const changed = real(fromHome(folder));
  const root = checkout(changed)?.root ?? changed;
  const own = real(fromHome(at));
  const repo = checkout(own)?.root;
  // Above all checkouts it may work in each of them.
  return repo ? repo === root : root === own || root.startsWith(`${own}/`);
}

/** Whether a chat may go on by itself. Leads and their workers wait for the owner to resume the run. */
function resumable({ session, archived, movedTo, orchestrate }: HostSession): boolean {
  return !!session.providerSessionId && !session.usageLimit && !archived && !movedTo && !orchestrate &&
    !session.orchestrationLeadId;
}

/** Waiting messages that each failed on their own only wait for their fix. */
function heldForOwner(session: Session): boolean {
  return session.queueStatus === "paused" && !pausedForRowErrors(session);
}

/** Whether a cut-off message can. A compaction has no reply to go on with. */
function continuable(value: HostSession): boolean {
  const { blocks } = value.session;
  const start = blocks.findLastIndex((block) => block.role === "user" && !block.draft && block.sentAt == null);
  // Without any work after it, the agent may never have got the message:
  // "continue" would then go on with the turn before, and lose this one.
  const begun = start >= 0 && blocks.slice(start + 1).some((block) => block.role !== "user" && block.role !== "system");
  return begun && !blocks[start].compaction && resumable(value);
}

/** A tool's script is only read live: it is never stored or sent to a device. */
function withoutCommand(event: HarnessEvent): HarnessEvent {
  if (event.type !== "tool.started" && event.type !== "tool.updated") {
    return event;
  }
  const { command: _, ...rest } = event;
  return rest;
}

export class HostEngine {
  readonly control: EngineControl;
  readonly secrets = new SecretResolver();
  readonly mirror: NodeMirror;
  readonly push: PhonePush;
  /** Git steps that run now. No chat starts in a checkout while one changes it. */
  private readonly gitSteps = new Set<{ projectId: string; folder?: string }>();
  /** Steps that run now and are in no chat's way, such as a push. */
  private steps = 0;
  private running = new Map<string, ActiveTurn>();
  /** Stopped by the owner since its last message. An outside model's report can outlive that. */
  private ownerStopped = new Set<string>();
  /** What the last message each agent got asked for. Its jobs, and the turns they wake, go on under it. */
  private intents = new Map<string, "default" | "plan" | "build">();
  private readonly agentProviders = new Map<string, HostProvider>();
  private readonly pendingBindings = new Set<string>();
  /** Running sessions, including streamed events not yet written to disk. */
  private live = new Map<
    string,
    {
      value: HostSession;
      provider: HostProvider;
      events: (HarnessEvent | { type: "background" })[];
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private closing = false;
  private closeReason: HostStopReason = "stopped";
  private listRevision = 1;
  private revisions = new Map<string, number>();
  private watches = new SessionWatches();
  private reports = new Map<string, { runs: ModelRun[]; timer: NodeJS.Timeout }>();
  private work = new BackgroundWork(
    id => this.backgroundChanged(id),
    id => this.running.has(id),
    id => {
      if (!this.closing && this.revisions.has(id)) this.bindProvider(this.store.session(id));
    },
    (id, turn) => this.providerTurn(id, turn),
  );
  readonly terminals = new Terminals();
  readonly tunnels = new Tunnels();
  /** Shown in the window here too, like a project the command line opened. */
  /** Projects left out of a phone's list because their folder was gone. */
  private readonly missing = new Set<string>();
  readonly sources = new ProjectSources((cwd) => this.openProject(cwd, "cli"));
  /** The command line removes a phone in the database only. */
  private readonly rightsTimer = setInterval(() => this.endUnallowed(), 15_000).unref();
  private readonly uploadTimer?: NodeJS.Timeout;

  constructor(
    readonly store: HostStore,
    private readonly providers: Partial<Record<RemoteProvider, HostProvider>>,
    readonly boot: HostBoot = { bootId: randomUUID(), startedAt: Date.now() },
    { pushSender, googlePost, ...controlOptions }: EngineControlOptions & { pushSender?: PushSender; googlePost?: GooglePost } = {},
  ) {
    this.push = new PhonePush(this, pushSender, googlePost);
    this.mirror = new NodeMirror(store.db.location() ? store.directory : undefined, waiting => {
      this.listRevision++;
      this.tunnels.closeMoved();
      this.watches.notify();
      if (this.push.enabled && waiting) {
        for (const id of waiting) this.push.changed(id, this.mirror.pendingChat(id));
      }
    }, parseCommand, store, (id, row) => this.push.changed(id, row, true));
    if (store.db.location()) {
      const sweep = () => {
        try {
          sweepUploads(store, expired => this.mirror.protectUploads(expired));
        } catch (error) {
          console.warn("Could not clear unused uploads", error);
        }
      };
      sweep();
      this.uploadTimer = setInterval(sweep, 60 * 60_000).unref();
    }
    // Provider dispatch is not transactional with SQLite. Never replay a send
    // automatically after a crash; its external effects may already exist.
    const sessions = store.sessions();
    for (const value of sessions) {
      this.revisions.set(value.session.id, value.revision);
      store.indexChat(value);
      store.restorePhoneMark(value);
    }
    for (const value of sessions) {
      if (value.status === "running") {
        // A question that ended with a crash takes its alert along.
        const row = summary(value);
        if (row.needsInput) this.push.changed(row.id, row, true);
        this.save(
          this.settled(
            value,
            "interrupted",
            hostInterruptedMessage(boot.lastStop?.reason ?? "crashed"),
            value.updatedAt,
          ),
          { type: "interrupted" },
        );
      }
      this.bindProvider(value);
    }
    this.control = new EngineControl(this, controlOptions, Object.keys(providers) as RemoteProvider[]);
    // A queue left after a stop or an interrupted turn waits for the user (as
    // after a stop): it goes after the next turn that ends cleanly.
  }

  session(id: string): HostSession | undefined {
    return this.live.get(id)?.value ?? (this.revisions.has(id) ? this.store.session(id) : undefined);
  }

  sync(id: string, revision?: number) {
    return this.store.sync(id, revision);
  }

  /** A recovery error belongs to the saved run, before any new turn retrying it. */
  addRunLoadNotice(id: string, text: string): void {
    this.flush(id);
    const current = this.session(id);
    if (!current) return;
    const blocks = [...current.session.blocks];
    // The CLI's --wait treats errors after the prompt as failures of that turn.
    const prompt = current.status === "running" ? blocks.findLastIndex(b => b.role === "user" && !b.draft) : -1;
    const index = prompt < 0 ? blocks.length : prompt;
    const last = blocks[index - 1];
    if (last?.role === "system" && last.notice === "error" && last.text === text) return;
    blocks.splice(index, 0, { id: randomUUID(), role: "system", notice: "error", text, streaming: false });
    const saved = this.save({ ...current, session: { ...current.session, blocks } }, { type: "session.error", message: text });
    const live = this.live.get(id);
    if (live) live.value = saved;
  }

  private backgroundChanged(id: string) {
    // Only a revision marker goes to disk. Don't move the chat up the list.
    const live = this.live.get(id);
    if (live) {
      live.events.push({ type: "background" });
      this.scheduledFlush(id, live.provider);
    } else if (this.revisions.has(id)) {
      const value = this.store.session(id);
      this.save(value, { type: "background" }, value.updatedAt);
    }
  }

  private clearReports(id: string) {
    clearTimeout(this.reports.get(id)?.timer);
    this.reports.delete(id);
  }

  /** Reports belong to the chat, independently of the provider and its turn. */
  reportRun(id: string, op: ModelRunOp) {
    const value = this.session(id);
    if (this.closing || !value || value.archived || value.movedTo) throw new Error("Session unavailable");
    const previous = this.reports.get(id)?.runs;
    const now = Date.now();
    const runs = applyModelRunOp(previous, op, now);
    const unchanged = op.action !== "start" && runs.length === (previous?.length ?? 0);
    if (unchanged && op.action === "end") return runs;
    this.clearReports(id);
    if (runs.length) {
      const expires = Math.min(...runs.map(run => run.expiresAt));
      const timer = setTimeout(() => {
        if (!this.closing) {
          try {
            this.reportRun(id, { action: "prune" });
          } catch (error) {
            console.error("Could not expire model reports:", error);
          }
        }
      }, Math.ceil(expires - now)).unref();
      this.reports.set(id, { runs, timer });
    }
    if (!unchanged) this.backgroundChanged(id);
    return runs;
  }

  hasBackgroundWork(id: string): boolean {
    const now = Date.now();
    return !!this.work.get(id)?.length || !!this.reports.get(id)?.runs.some(run => run.expiresAt > now);
  }

  sessions(): HostSession[] {
    return this.store.sessions().map((value) => this.live.get(value.session.id)?.value ?? value);
  }

  async stopSession(id: string): Promise<void> {
    const value = this.session(id);
    if (!value) {
      return;
    }
    const active = this.running.get(id);
    this.ownerStopped.add(id);
    if (value.continueOnStart) this.save({ ...value, continueOnStart: undefined }, { type: "continue" });
    if (value.status === "running" && value.runId) {
      this.command({ type: "cancel", commandId: randomUUID(), sessionId: id, runId: value.runId });
      if (active) {
        let timer: ReturnType<typeof setTimeout> | undefined;
        try {
          await Promise.race([
            active.done,
            new Promise<never>((_resolve, reject) => {
              timer = setTimeout(() => reject(new Error("Session did not stop; its checkout was retained")), 10_000);
            }),
          ]);
        } finally {
          clearTimeout(timer);
        }
      }
    } else if (this.work.get(id)) {
      this.work.release(id);
      this.backgroundChanged(id);
      await this.work.ready(id);
    } else {
      const { harness } = value.session;
      // A removed agent can't start again, but what it still has open can stop.
      const gone = isAddedHarness(harness) && !addedAgent(harness);
      await (gone ? this.agentProviders.get(harness) : this.provider(harness))?.stop(id);
      // stop forgets the provider conversation, including during orchestration recovery.
      const retained = this.session(id);
      if (retained && retained.status !== "running") this.bindProvider(retained);
    }
  }

  async openProject(path: string, origin?: HostProject["origin"]) {
    if (!isAbsolute(path) || path.includes("\0"))
      throw new Error("Choose an absolute directory path on the host");
    const cwd = real(await realpath(path).catch(() => {
      throw new Error("Folder not found on this machine");
    }));
    if (!(await stat(cwd)).isDirectory())
      throw new Error("Project path is not a directory");
    const { project, added } = this.store.addProjectWithStatus(cwd, basename(cwd), origin, Date.now());
    const back = this.missing.delete(project.id);
    if (added || back || this.mirror.removalTime(project.id) !== undefined) this.listsChanged();
    return project;
  }

  /** Ends the terminals and copies of devices that are gone, or may not have them any more. */
  endUnallowed(): void {
    const having = new Set([...this.terminals.devices(), ...this.sources.devices(), ...this.tunnels.devices()]);
    if (!having.size) return;
    const allowed = new Map(this.store.devices()
      .filter(({ rights }) => !rights || rights.includes("full")).map(({ id, rights }) => [id, rights]));
    for (const device of having) {
      if (allowed.has(device)) {
        const rights = allowed.get(device);
        const access = rights && new PhoneAccess(this.store, this.mirror, rights);
        if (access) this.tunnels.closeHidden(device, access);
        // One in a folder it may not see any more. This also ends a read that waits for output.
        for (const { id, cwd } of access ? this.terminals.list(device) : []) {
          if (access!.hides(cwd)) this.terminals.close(device, id);
        }
        continue;
      }
      this.terminals.closeAll(device);
      this.tunnels.closeAll(device);
      void this.sources.stopAll(device);
    }
  }

  /** What phones may see changed, so each has to ask for its lists again. */
  listsChanged(): void {
    this.listRevision++;
    this.watches.notify();
  }

  /** Takes in what a Clupiler window has open. The projects of the window on
   * this computer are folders here, so a phone can go on in them by itself. */
  async publish(params: Record<string, unknown>): Promise<PublishReceipt> {
    if (params.here !== true || !Array.isArray(params.projects)) return this.mirror.publish(params);
    const clients = this.showsClients();
    if (!clients) params = withoutClients(params);
    const folders = new Map<string, Promise<string | undefined>>();
    const folder = (path: string) => {
      let check = folders.get(path);
      if (!check) {
        check = realpath(fromHome(path)).then(cwd => {
          if (clients || (!isClientPath(path) && !isClientPath(cwd))) return real(cwd);
        }).catch(() => undefined);
        folders.set(path, check);
      }
      return check;
    };
    const projects = this.store.projects();
    // A registered folder may have moved and left a link at its old path.
    const byFolder = new Map<string, HostProject>();
    await Promise.all(projects.map(async project => {
      const cwd = await folder(project.cwd);
      if (cwd && (!byFolder.has(cwd) || cwd === project.cwd)) byFolder.set(cwd, project);
    }));
    const own = new Map<string, string>();
    for (const project of params.projects as { id: string; cwd: string }[]) {
      try {
        const cwd = await folder(project.cwd);
        if (cwd && (await stat(cwd)).isDirectory()) {
          const registered = byFolder.get(cwd) ?? this.store.windowProject(cwd, basename(cwd));
          own.set(project.id, registered.id);
        }
      } catch {
        // The folder is gone. Its chats can still be read.
      }
    }
    const looks = await Promise.all(readLooks(params.looks, !!clients).map(async look => {
      const resolved = await folder(look.cwd);
      if (!resolved) return [];
      const cwd = byFolder.get(resolved)?.cwd ?? resolved;
      return [{ ...look, cwd, source: cwd === look.cwd ? undefined : look.cwd }];
    }));
    // Two registered projects can be one folder. The rail showing it keeps both.
    const places = await Promise.all(projects.map(async project => {
      const cwd = await folder(project.cwd);
      return { ...project, cwd: (cwd && byFolder.get(cwd)?.cwd) ?? project.cwd };
    }));
    const local = { own, clients, looks: looks.flat(), projects: places };
    return { ...this.mirror.publish(params, local), ...(clients ? { clients } : {}) };
  }

  async phoneProjects(): Promise<HostProject[]> {
    const projects = this.store.projects();
    const exists = await Promise.all(projects.map(async ({ id, cwd }) => {
      const found = await stat(cwd).then(info => info.isDirectory(), () => false);
      // At once: it can be opened again while the other folders are looked up.
      if (!found) this.missing.add(id);
      return found;
    }));
    const removed = this.mirror.removedAt;
    const activity = Object.keys(removed).length ? this.store.projectActivity() : undefined;
    const windows = this.store.windowProjects().filter(({ id }) => this.mirror.windowSummaries(id).length);
    return projects.filter((_, i) => exists[i]).concat(windows).filter(project =>
      this.onPhone(project, removed[project.id], activity));
  }

  private onPhone({ id, createdAt }: HostProject, at?: number, activity?: Map<string, number>): boolean {
    return at === undefined || (createdAt ?? 0) > at || ((activity ?? this.store.projectActivity()).get(id) ?? 0) > at ||
      this.mirror.windowSummaries(id).some(chat => chat.updatedAt > at);
  }

  /** Single-project equivalent of the phone's project list, with no await between the check and a push. */
  phoneProject(id: string): HostProject | undefined {
    if (id.startsWith("node:")) return this.mirror.projects(true).find(project => project.id === id);
    const project = this.store.project(id);
    if (this.store.isWindowProject(id) ? !this.mirror.windowSummaries(id).length :
      !statSync(project.cwd, { throwIfNoEntry: false })?.isDirectory()) return;
    return this.onPhone(project, this.mirror.removalTime(id)) ? project : undefined;
  }

  /** Whether a phone may see the client projects, so the window here should share those too. */
  private showsClients(): true | undefined {
    return this.store.devices().some(({ rights }) => rights?.includes("clients")) || undefined;
  }

  /** Runs `action` while none of the project's chats run. `folder` is the one it
   * changes; the window's chats elsewhere are not in its way. */
  async withIdleProject<T>(
    projectId: string,
    action: () => Promise<T>,
    folder?: string,
  ): Promise<T> {
    if (this.closing) throw new Error("Host is stopping");
    if (this.gitStepIn(projectId, folder))
      throw new Error(folder === undefined
        ? "A branch switch is already in progress"
        : "Another change to this folder is already in progress");
    // With a folder, only those that work in its checkout: each chat can have a copy of its own.
    const running = (session: HostSessionSummary) =>
      (session.status === "running" || this.work.get(session.id)) && (folder === undefined || sameCheckout(session, folder));
    if (
      this.store.summaries(projectId).some(running) ||
      (folder !== undefined && this.mirror.windowChats().some(running))
    )
      throw new Error(
        "Wait for running host sessions to finish",
      );
    const step = { projectId, folder };
    this.gitSteps.add(step);
    try {
      return await action();
    } finally {
      this.gitSteps.delete(step);
    }
  }

  private gitStepIn(projectId: string, cwd?: string): boolean {
    return [...this.gitSteps].some((step) => step.projectId === projectId &&
      (step.folder === undefined || cwd === undefined || sameCheckout({ cwd }, step.folder)));
  }

  private provider(id: string): HostProvider {
    if (isAddedHarness(id)) {
      if (!addedAgent(id)) {
        throw new Error(MISSING_AGENT);
      }
      let provider = this.providers[id] ?? this.agentProviders.get(id);
      if (!provider) {
        provider = acpHostProvider(id);
        this.agentProviders.set(id, provider);
      }
      return provider;
    }
    const provider = this.providers[id as RemoteProvider];
    if (!provider) throw new Error(`${id} is not available on this host`);
    return provider;
  }

  runTextPrompt(harness: string, input: TextPromptInput): Promise<string> {
    return runReviewText(this.provider(harness), input);
  }

  private bindProvider(value: HostSession): void {
    const { session } = value;
    if (!session.providerSessionId) {
      return;
    }
    if (isAddedHarness(session.harness) && !addedAgent(session.harness)) {
      this.pendingBindings.add(session.id);
      return;
    }
    const provider = this.provider(session.harness);
    const owner = this.store.providerAccount(session.id) ?? session.providerAccountId ?? "default";
    provider.bind(session.id, session.providerSessionId, session.cwd, owner);
    this.pendingBindings.delete(session.id);
  }

  private save(value: HostSession, event: unknown, updatedAt = Date.now()): HostSession {
    const previous = this.store.session(value.session.id);
    const saved = this.store.transaction(() => {
      const saved = this.store.save(
        { ...value, revision: value.revision + 1, updatedAt },
        event,
      );
      const batch = event as { type?: string; events?: HarnessEvent[] };
      if (batch.type === "events" && batch.events?.some((event) => event.type === "session.providerBound")) {
        this.store.recordProviderAccount(saved.session.id, saved.session.providerAccountId ?? "default");
      }
      return saved;
    });
    this.changed(saved, previous);
    return saved;
  }

  private changed(value: HostSession, previous?: HostSession): void {
    const { id } = value.session;
    this.revisions.set(id, value.revision);
    const removed = value.archived || value.movedTo;
    const jobs = this.work.get(id);
    const modelRuns = this.reports.get(id)?.runs;
    const work = !removed && (jobs || modelRuns)
      ? runningWork({ ...value.session, modelRuns }, !!jobs && value.status === "running", jobs ?? [], this.running.get(id)?.providerStart)
      : undefined;
    const workChanged = this.store.setRunning(id, work);
    // The list shows each session's summary; any change in it but the
    // revision and time stamp (status, title, needs-you, draft ...) is a list change.
    const removedAt = this.mirror.removalTime(value.projectId);
    const row = summary(value);
    if (!previous || listKey(summary(previous)) !== listKey(row) ||
      (removedAt !== undefined && previous.updatedAt <= removedAt && value.updatedAt > removedAt)) {
      this.listRevision++;
      this.push.changed(row.id, row.needsInput && !row.archived ? row : undefined);
    } else if (workChanged) {
      this.listRevision++;
    }
    this.watches.notify();
  }

  /** Exposed for lifecycle diagnostics and cleanup assertions. */
  get pendingWatchCount(): number {
    return this.watches.size;
  }

  /**
   * Work a stop would cut off: turns, a worker's checks between turns, a
   * phone's terminals in use, projects being copied, and steps that change
   * files or a repository. An automatic update waits until this is zero.
   */
  get busyCount(): number {
    const background = [...this.work.ids].filter(id => !this.running.has(id)).length;
    return this.running.size + background + this.gitSteps.size + this.steps + this.terminals.inUseCount + this.sources.runningCount +
      (this.control.orchestrator.working ? 1 : 0);
  }

  /**
   * Takes no more work if none is running, so the stop that follows cuts
   * nothing off. While some runs it changes nothing and says false.
   */
  closeIfIdle(): boolean {
    if (this.busyCount > 0) return false;
    this.closing = true;
    this.control.stopping = true;
    this.control.orchestrator.suspend();
    this.terminals.closed = true;
    this.tunnels.closeAll();
    this.sources.closed = true;
    return true;
  }

  /** Runs a step that changes no folder here, such as a push, and counts it as work while it runs. */
  async whileBusy<T>(action: () => Promise<T>): Promise<T> {
    if (this.closing) throw new Error("Host is stopping");
    this.steps++;
    try {
      return await action();
    } finally {
      this.steps--;
    }
  }

  /** Where the next watch continues from. */
  listPosition(): { bootId: string; listRevision: number } {
    return { bootId: this.boot.bootId, listRevision: this.listRevision };
  }

  watch(params: SessionWatchParams, signal: AbortSignal): Promise<SessionWatchResult> {
    return this.watches.watch(params, signal, () => ({
      ...this.listPosition(),
      changed: Object.entries(params.known).flatMap(([id, known]) => {
        const revision = this.revisions.get(id) ?? this.mirror.revisionOf(id) ?? -1;
        return revision === known ? [] : [{ id, revision }];
      }),
      timedOut: false,
    }));
  }

  deleteSession(id: string): void {
    const run = this.control.orchestrator.forSession(id);
    if (run && (run.status === "active" || run.status === "paused" ||
      run.tasks.some((task) => task.status === "running" || task.status === "cancelling"))) {
      throw new Error("Stop orchestration before deleting its lead or workers");
    }
    this.store.deleteSession(id);
    this.clearReports(id);
    this.work.release(id);
    this.control.grants.revoke(id);
    this.intents.delete(id);
    this.ownerStopped.delete(id);
    this.revisions.delete(id);
    this.pendingBindings.delete(id);
    this.push.changed(id);
    this.listRevision++;
    this.watches.notify();
  }

  updateSession(id: string, patch: Parameters<HostStore["updateSession"]>[1], fromPhone = false) {
    this.flush(id);
    const previous = this.store.session(id);
    if (fromPhone && patch.archived) {
      const run = this.control.orchestrator.forSession(id);
      if (previous.status === "running" || this.work.get(id) || run?.status === "active" ||
        run?.tasks.some(task => task.status === "running" || task.status === "cancelling")) {
        throw new Error("This chat is still running. Stop it first");
      }
    }
    const summary = this.store.updateSession(id, patch);
    this.changed(this.store.session(id), previous);
    const live = this.live.get(id);
    if (live) live.value = this.store.session(id);
    if (patch.archived) {
      this.clearReports(id);
      this.control.grants.revoke(id);
      if (this.session(id)?.status === "running") {
        void this.stopSession(id).catch((error) => console.error("Could not stop archived session:", error));
      } else {
        if (this.work.get(id)) this.work.release(id);
        this.control.pauseLead(id, "The lead was archived. Send a new turn to resume its retained workers.");
      }
    }
    return summary;
  }

  private flush(id: string): void {
    const live = this.live.get(id);
    if (!live) return;
    clearTimeout(live.timer);
    live.timer = undefined;
    if (!live.events.length) return;
    const events = live.events;
    live.value = this.save(live.value, { type: "events", events },
      events.every(event => event.type === "background") ? live.value.updatedAt : undefined);
    live.events = [];
  }

  private scheduledFlush(id: string, provider: HostProvider): void {
    try {
      this.flush(id);
    } catch (error) {
      const active = this.running.get(id);
      if (active) active.persistenceFailed = true;
      console.error(
        "Session persistence failed; stopping its provider:",
        error instanceof Error ? error.message : "unknown error",
      );
      void this.stopProvider(id, provider);
    }
  }

  private stopProvider(id: string, provider: HostProvider): Promise<void> {
    const active = this.running.get(id);
    if (!active || !provider.watchSession) return provider.stop(id);
    // A forced stop may produce no turnEnded. Unblock settlement and make
    // it wait for this very stop before another send can reuse the process.
    this.work.forget(id);
    return active.stopping ??= provider.stop(id);
  }

  private retrySettlement(
    id: string,
    runId: string,
    provider: HostProvider,
  ): void {
    if (this.closing || this.retryTimers.has(id)) return;
    const timer = setTimeout(() => {
      this.retryTimers.delete(id);
      void (async () => {
        try {
          await provider.stop(id);
          this.flush(id);
          const latest = this.store.session(id);
          if (latest.runId === runId && latest.status === "running")
            this.save(
              this.settled(
                latest,
                "interrupted",
                "Session storage failed during this turn. Inspect its work before continuing.",
                latest.updatedAt,
              ),
              { type: "interrupted", reason: "persistence failure" },
            );
          this.live.delete(id);
          const active = this.running.get(id);
          this.running.delete(id);
          this.bindProvider(latest);
          this.notifyCompletion(id, active, active?.cancelled ? "cancelled" : "failed",
            active?.error ?? "Session storage failed during this turn. Inspect its work before continuing.");
        } catch (error) {
          console.error(
            "Retrying session persistence:",
            error instanceof Error ? error.message : "unknown error",
          );
          this.retrySettlement(id, runId, provider);
        }
      })();
    }, 1_000);
    timer.unref?.();
    this.retryTimers.set(id, timer);
  }

  command(raw: unknown, internal?: {
    sessionId?: string;
    sessionPatch?: QuickLaunch["sessionPatch"];
    orchestrationLeadId?: string;
    managed?: boolean;
    agent?: boolean;
    queuedId?: string;
    /** The caller is a paired phone. Never read from the request itself. */
    phone?: boolean;
  }): CommandReceipt {
    if (this.closing) throw new Error("Host is stopping");
    const request = parseCommand(raw);
    if (request.commandId.startsWith("queued-send:") && !internal?.queuedId)
      throw new Error("Command IDs starting with queued-send: are reserved");
    const patch = request.type === "create" ? internal?.sessionPatch : undefined;
    // The launch builds a fresh lead timestamp on each retry. Only the role is requested.
    const sessionPatch = patch && { ...patch, lead: patch.lead && { ...patch.lead, since: undefined } };
    const signature = createHash("sha256")
      .update(JSON.stringify({ ...request, sessionPatch }))
      .digest("hex");
    const recorded = this.store.receipt(request.commandId, signature);
    if (recorded) return recorded;
    // Resolve the row only after checking the original receipt. A retry may
    // arrive after the message has already left the queue.
    let selected: QueuedMessage | undefined;
    if (request.type === "sendQueued") {
      const current = this.store.session(request.sessionId);
      if (current.status !== "running") {
        selected = waitingMessage(current.session, request.messageId);
      }
    }
    const command = selected && request.type === "sendQueued"
      ? queuedSend(request.sessionId, selected, request.commandId)
      : request;
    const queuedId = selected?.id ?? internal?.queuedId;
    if ((command.type === "send" || command.type === "sendQueued" || command.type === "compact") && !internal?.managed) {
      const own = this.control.orchestrator.run(command.sessionId);
      const resume = command.type === "send" && !internal?.agent &&
        own?.status === "paused" && !!this.session(command.sessionId)?.orchestrate;
      const error = resume ? null : this.control.orchestrator.submissionError(command.sessionId);
      if (error) {
        throw new Error(error);
      }
    }
    // Commands apply to the latest state, including batched stream output.
    if (command.type !== "create") this.flush(command.sessionId);
    let effect: ((saved: HostSession) => void) | undefined;
    const { receipt, saved, previous } = this.store.transaction(() => {
      let value: HostSession;
      let previous: HostSession | undefined;
      if (command.type === "create") {
        const project = this.store.project(command.projectId);
        const cwd = resolveHostWorktree(project.cwd, command.worktreeCwd);
        if (this.gitStepIn(project.id, cwd))
          throw new Error("Wait for the branch switch to finish");
        if (command.orchestrate && !this.control.options.cliPath) {
          throw new Error("Background orchestration requires serve --cli-path <path>");
        }
        const unfit = command.orchestrate && leadError(command.harness);
        if (unfit) {
          throw new Error(unfit);
        }
        accountEnv(this.store.directory, command.harness, command.accountId);
        this.control.checkClientSeat(command.harness, command.accountId, project.id);
        this.control.checkClientHarness(command.harness, project.cwd, cwd);
        this.provider(command.harness);
        this.store.adoptProject(project.id);
        const now = Date.now();
        value = {
          projectId: project.id,
          accountId: command.accountId,
          orchestrate: command.orchestrate,
          autoWorktreeBranch: command.autoWorktreeBranch,
          revision: 0,
          status: "idle",
          createdAt: now,
          updatedAt: now,
          ...(internal?.phone ? { startedOn: "phone" as const } : {}),
          session: {
            title: "New remote session",
            ...internal?.sessionPatch,
            id: internal?.sessionId ?? randomUUID(),
            cwd,
            ...(internal?.orchestrationLeadId ? { orchestrationLeadId: internal.orchestrationLeadId } : {}),
            harness: command.harness,
            providerAccountId: command.accountId,
            model: command.model,
            runtimeMode: command.runtimeMode,
            modelSettings: command.modelSettings ?? {},
            ...(cwd !== project.cwd
              ? { ...(command.autoWorktreeBranch ? { branch: command.autoWorktreeBranch } : {}), worktreeCwd: cwd }
              : {}),
            blocks: [],
          },
        };
      } else {
        value = this.store.session(command.sessionId);
        previous = value;
        if (value.movedTo && ["send", "sendQueued", "moveQueued", "removeQueued", "editQueued", "draft", "compact", "configure", "retire"].includes(command.type)) {
          throw new Error(movedMessage(value.movedTo));
        }
        if (
          (command.type === "send" || command.type === "sendQueued" || command.type === "compact") &&
          this.gitStepIn(value.projectId, value.session.worktreeCwd ?? value.session.cwd)
        )
          throw new Error("Wait for the branch switch to finish");
        if (command.type === "retire") {
          if (value.status === "running") {
            throw new Error("Stop the turn before moving this session");
          }
          effect = () => {
            this.work.release(command.sessionId);
            this.clearReports(command.sessionId);
            this.control.grants.revoke(command.sessionId);
          };
          value = {
            ...value,
            movedTo: command.movedTo,
            session: {
              ...value.session,
              blocks: [...value.session.blocks, { id: command.commandId, role: "system", text: movedMessage(command.movedTo) }],
            },
          };
        } else if (command.type === "configure") {
          if (value.status === "running")
            throw new Error(
              "Wait for the current turn before changing settings",
            );
          if (this.work.get(command.sessionId))
            throw new Error("Wait for background work to finish before changing settings");
          const selectedAccount = command.accountId ?? value.accountId;
          // Claude history is copied to the new account's home; Codex history
          // is not, so a started Codex chat would resume empty (Codex review).
          if (
            value.session.harness === "codex" &&
            value.session.providerSessionId &&
            (selectedAccount ?? "default") !== (value.accountId ?? "default")
          ) {
            throw new Error("Start a new chat to use another Codex account; this one would lose its history");
          }
          accountEnv(this.store.directory, value.session.harness, selectedAccount);
          this.control.checkClientSeat(value.session.harness, selectedAccount, value.projectId);
          value = {
            ...value,
            accountId: selectedAccount,
            session: {
              ...value.session,
              providerAccountId: selectedAccount,
              model: command.model,
              modelSettings: command.modelSettings,
              runtimeMode: command.runtimeMode,
            },
          };
        } else if (command.type === "draft") {
          if (
            value.status === "running" ||
            value.session.blocks.some((block) => block.draft)
          )
            throw new Error("This session cannot save another draft right now");
          const attachments = resolveAttachments(
            this.store,
            command.attachments ?? [],
          );
          value = {
            ...value,
            session: {
              ...value.session,
              title: value.session.blocks.length || value.session.title !== "New remote session"
                ? value.session.title
                : titleFromPrompt(
                    command.text,
                    value.session.harness,
                    attachments,
                  ),
              blocks: [
                ...value.session.blocks,
                {
                  id: command.commandId,
                  role: "user",
                  text: command.text,
                  ...(attachments.length ? { attachments } : {}),
                  draft: true,
                },
              ],
            },
          };
        } else if (command.type === "removeDraft") {
          const draft = value.session.blocks.find(
            (block) => block.id === command.draftBlockId && block.draft,
          );
          if (!draft) throw new Error("Draft not found");
          value = {
            ...value,
            session: {
              ...value.session,
              blocks: value.session.blocks.filter(
                (block) => block.id !== draft.id,
              ),
            },
          };
        } else if (command.type === "sendQueued" || command.type === "moveQueued" ||
          command.type === "removeQueued" || command.type === "editQueued") {
          const { sessionId, messageId } = command;
          const provider = command.type === "sendQueued" ? this.provider(value.session.harness) : undefined;
          const message = waitingMessage(value.session, messageId);
          const active = this.running.get(sessionId);
          if (value.unconfirmedSteers?.includes(messageId)) throw new Error("This message is already being sent");
          if (command.type === "removeQueued") {
            value = { ...value, session: dequeueQueuedMessage(value.session, messageId) };
          } else if (command.type === "editQueued") {
            const error = queueEditError(message, command.text);
            if (error) throw new Error(error);
            value = { ...value, session: editQueuedMessage(value.session, messageId, command.text) };
          } else if (command.type === "moveQueued") {
            value = { ...value, session: moveQueued(value.session, message, "up") };
          } else if (!provider?.steer || !active?.acceptingSteers || active.cancelled || needsOwnTurn(message) ||
            (active.providerStart != null && !this.work.pendingTurn(sessionId))) {
            const session = moveQueued(value.session, { ...message, error: undefined }, 0);
            // Choosing a message releases a held queue once this turn ends well.
            value = { ...value, session: active ? { ...session, queueStatus: "active", queueStopped: undefined } : session };
          } else {
            // This message joins the running turn, so it skips beforeTurn's checks.
            this.control.checkClientSeat(value.session.harness, value.session.providerAccountId ?? value.accountId, value.projectId);
            this.control.checkClientHarness(value.session.harness, this.store.project(value.projectId).cwd, value.session.cwd);
            value = { ...value, unconfirmedSteers: [...(value.unconfirmedSteers ?? []), messageId] };
            effect = saved => this.steer(active, saved, provider, message);
          }
        } else if (command.type === "send" || command.type === "compact") {
          const provider = this.provider(value.session.harness);
          if (
            value.status === "running" &&
            (command.type === "compact" ||
              command.draftBlockId !== undefined ||
              command.planBlockId !== undefined)
          )
            throw new Error("This session is already running");
          if (
            value.status === "running" &&
            command.type === "send" &&
            command.draftBlockId === undefined &&
            command.planBlockId === undefined
          ) {
            const attachments = resolveAttachments(
              this.store,
              command.attachments ?? [],
            );
            const queued = value.session.queuedMessages ?? [];
            if (!queued.some((message) => message.id === command.commandId)) {
              value = {
                ...value,
                session: {
                  ...value.session,
                  queuedMessages: [
                    ...queued,
                    {
                      id: command.commandId,
                      text: command.text,
                      attachments,
                      ...(command.intent ? { intent: command.intent } : {}),
                    },
                  ],
                  queueStatus: "active",
                  queueStopped: undefined,
                },
              };
            }
          } else {
          if (command.type === "compact" && !provider.compact)
            throw new Error(
              "Context compaction is unavailable for this provider",
            );
          const draft =
            command.type === "send" && command.draftBlockId
              ? value.session.blocks.find(
                  (block) => block.id === command.draftBlockId && block.draft,
                )
              : undefined;
          if (command.type === "send" && command.draftBlockId && !draft)
            throw new Error("Draft not found");
          const plan =
            command.type === "send" && command.planBlockId
              ? value.session.blocks.find(
                  (block) =>
                    block.id === command.planBlockId && block.role === "plan",
                )
              : undefined;
          if (
            command.type === "send" &&
            command.planBlockId &&
            (!plan ||
              !plan.text.trim() ||
              plan.streaming ||
              plan.plan?.status === "building" ||
              plan.plan?.status === "built")
          )
            throw new Error("Plan is not ready to build");
          // The row in this transaction owns the text, even for a prepared follow-up.
          const queued = queuedId ? waitingMessage(value.session, queuedId)
            : command.type === "send" ? value.session.queuedMessages?.find(message => message.id === command.commandId)
            : undefined;
          const prompt = command.type === "send" ? queued?.text ?? command.text : "/compact";
          const attachments =
            command.type === "send"
              ? (draft?.attachments ??
                queued?.attachments ??
                resolveAttachments(this.store, command.attachments ?? []))
              : [];
          const runId = randomUUID();
          const firstTurn =
            command.type === "send" &&
            !value.session.blocks.some((block) => !block.draft);
          const placeholderTitle =
            value.session.title === "New remote session" ||
            canReplaceSessionTitle(
              value.session.title,
              value.session.harness,
              harnessLabel(value.session.harness),
            );
          const model = resolveModel(
            value.session.harness,
            value.session.model,
          );
          const sessionForSend = queued
            ? dequeueQueuedMessage(value.session, queued.id)
            : value.session;
          // Only a direct owner submission replaces the composer's unsent draft.
          const keepDraft = !draft && (internal?.agent || internal?.managed || !!queuedId ||
            (command.type === "send" && command.keepDraft));
          value = {
            ...value,
            status: "running",
            continueOnStart: undefined,
            runId,
            session: {
              ...sessionForSend,
              busy: true,
              pendingQuestion: undefined,
              title:
                firstTurn && placeholderTitle
                  ? titleFromPrompt(
                      prompt,
                      value.session.harness,
                      attachments,
                    )
                  : value.session.title,
              blocks: [
                ...sessionForSend.blocks
                  .filter((block) => !block.draft || keepDraft)
                  .map((block) =>
                    block === plan
                      ? {
                          ...block,
                          plan: {
                            ...(block.plan ?? { status: "ready" as const }),
                            status: "building" as const,
                            approvedText: block.text,
                          },
                        }
                      : block,
                  ),
                {
                  id: queued?.id ?? command.commandId,
                  role: "user",
                  text: prompt,
                  ...(queued ? queuedCards(queued) : {}),
                  ...(command.type === "compact" ? { compaction: true } : {}),
                  ...(attachments.length ? { attachments } : {}),
                  startedAt: Date.now(),
                  turnModel: {
                    harness: value.session.harness,
                    id: value.session.model,
                    name:
                      model.id === value.session.model
                        ? model.name
                        : value.session.model.replace(/^[^:]+:/, ""),
                  },
                },
              ],
            },
          };
          effect = (saved) => {
            this.run(
              saved,
              command.type === "compact" ? null : queued ? queuedPrompt(queued) : prompt,
              command.type === "send"
                ? (command.intent ??
                  (queued?.intent === "plan" || queued?.intent === "build" ? queued.intent : undefined))
                : undefined,
              attachments,
              command.type === "send" && !internal?.agent && !internal?.managed,
              firstTurn ? placeholderTitle : undefined,
            );
          };
          }
        } else {
          if (value.runId !== command.runId || value.status !== "running")
            throw new Error(
              "This request belongs to a finished or replaced turn",
            );
          // Approval and cancellation still belong to the live turn after removal.
          const provider = this.live.get(command.sessionId)?.provider ?? this.provider(value.session.harness);
          if (command.type === "cancel") {
            effect = () => {
              const active = this.running.get(command.sessionId);
              if (active) active.cancelled = true;
              this.ownerStopped.add(command.sessionId);
              if (!this.control.completions.has(command.sessionId)) {
                this.control.pauseLead(command.sessionId, "The lead was stopped. Send a new turn to resume its retained workers.");
              }
              const forceStop = () => {
                if (this.running.get(command.sessionId) === active) {
                  void this.stopProvider(command.sessionId, provider).catch((error) => console.error("Could not stop cancelled provider:", error));
                }
              };
              const fallback = setTimeout(forceStop, 2_000);
              void active?.done.finally(() => clearTimeout(fallback));
              void provider.cancel(command.sessionId).catch(forceStop);
            };
          } else if (command.type === "approve") {
            const pending = value.session.blocks.some(
              (block) =>
                block.approval?.requestId === command.requestId &&
                !block.approval.decided,
            );
            if (!pending) throw new Error("Approval is already resolved");
            if (command.decision !== "deny") {
              // The project can become a client's while the agent waits.
              this.control.checkClientHarness(value.session.harness, this.store.project(value.projectId).cwd, value.session.cwd);
            }
            value = {
              ...value,
              session: applyHarnessEvent(value.session, {
                type: "approval.resolved",
                requestId: command.requestId,
                decision: command.decision,
              }),
            };
            effect = () =>
              provider.approve(
                command.sessionId,
                command.requestId,
                command.decision,
              );
          } else {
            if (value.session.pendingQuestion?.requestId !== command.requestId)
              throw new Error("Question is already resolved");
            if (command.reply.kind !== "skipped") {
              this.control.checkClientHarness(value.session.harness, this.store.project(value.projectId).cwd, value.session.cwd);
            }
            value = {
              ...value,
              session: { ...value.session, pendingQuestion: undefined },
            };
            effect = () =>
              provider.answer(
                command.sessionId,
                command.requestId,
                command.reply,
              );
          }
        }
      }
      const saved = this.store.save(
        {
          ...value,
          revision: value.revision + 1,
          // Creation already initialized both timestamps from the same clock read.
          updatedAt: command.type === "create" ? value.updatedAt : Date.now(),
        },
        { type: "command", command: request },
      );
      const result = {
        commandId: command.commandId,
        sessionId: saved.session.id,
        revision: saved.revision,
      };
      this.store.recordReceipt(signature, result);
      return { receipt: result, saved, previous };
    });
    this.changed(saved, previous);
    const live = this.live.get(saved.session.id);
    if (live) live.value = saved;
    // A receipt means durable host acceptance, not provider completion.
    effect?.(saved);
    return receipt;
  }

  private generateFirstTurnNames(
    value: HostSession,
    provider: HostProvider,
    message: string,
    generateTitle: boolean,
  ): void {
    const { id, cwd, harness, title } = value.session;
    if (generateTitle && provider.generateTitle) {
      void provider
        .generateTitle({ sessionId: id, cwd, message, providerAccountId: value.session.providerAccountId })
        .then((generated) => {
          if (!generated) return;
          this.flush(id);
          const current = this.store.session(id);
          if (current.session.title !== title) return;
          const saved = this.save(
            {
              ...current,
              session: {
                ...current.session,
                title: formatSessionTitle(harness, generated.title),
              },
            },
            { type: "session.generatedTitle" },
          );
          const live = this.live.get(id);
          if (live) live.value = saved;
        })
        .catch((error) =>
          console.debug("[monocode] remote session title", error),
        );
    }
    const temporary = value.autoWorktreeBranch;
    if (temporary && provider.generateBranchName) {
      const naming = provider.generateBranchName(cwd, message, value.session.providerAccountId);
      // Nothing makes the name again later, so a stop before the branch is
      // renamed and the chat saved would leave it on its temporary name for
      // good. All of it counts as work; the provider gives up by itself.
      this.steps++;
      void naming
        .then(async (fragment) => {
          const branch = fragment ? namedWorktreeBranch(fragment) : null;
          if (!branch) return;
          // A title/branch request may finish after the conversation was deleted.
          const currentBeforeRename = this.store.session(id);
          if (currentBeforeRename.autoWorktreeBranch !== temporary) return;
          // An update waits for this, so only a forced stop gets here: it
          // must not find a branch half renamed.
          if (this.closing) return;
          const project = this.store.project(value.projectId);
          await renameHostWorktreeBranch(project.cwd, cwd, temporary, branch,
            () => this.store.session(id).autoWorktreeBranch === temporary);
          this.flush(id);
          const current = this.store.session(id);
          const saved = this.save(
            {
              ...current,
              autoWorktreeBranch: undefined,
              session: { ...current.session, branch },
            },
            { type: "session.generatedBranch", branch },
          );
          const live = this.live.get(id);
          if (live) live.value = saved;
        })
        .catch((error) =>
          console.debug("[monocode] remote worktree branch", error),
        )
        .finally(() => {
          this.steps--;
        });
    }
  }

  private steer(active: ActiveTurn, { session, revision }: HostSession, provider: HostProvider, message: QueuedMessage): void {
    const { id, cwd, model, modelSettings } = session;
    active.missedSteers.delete(message.id);
    const deliver = async () => provider.steer!({
      sessionId: id, cwd, model, modelSettings, text: queuedPrompt(message),
      attachments: prepareAttachments(message.attachments),
    });
    const finish = (rejection?: { reason: unknown }) => {
      // A timeout releases this turn. Its late answer cannot touch a retry,
      // a moved or deleted session, or a closed database.
      if (!active.steers.delete(message.id)) return;
      this.flush(id);
      const live = this.live.get(id)!;
      const value = live.value;
      const remaining = value.unconfirmedSteers!.filter(key => key !== message.id);
      let next = value.session;
      if (!rejection) {
        next = appendSteerUser(dequeueQueuedMessage(next, message.id), message.text, message.attachments,
          { id: message.id, ...queuedCards(message) });
      } else if (rejection.reason instanceof TurnNotReadyError) {
        // Insert after earlier submissions wherever they are now, even after a Move up.
        const queue = next.queuedMessages!.filter(row => row.id !== message.id);
        const after = queue.findLastIndex(row => (active.missedSteers.get(row.id) ?? Infinity) < revision);
        active.missedSteers.set(message.id, revision);
        queue.splice(after + 1, 0, { ...message, error: undefined });
        // Choosing it releases a held queue, like a Send next with no live turn.
        next = { ...next, queuedMessages: queue, queueStatus: "active", queueStopped: undefined };
      } else {
        const reason = rejection.reason;
        const error = (reason instanceof Error ? reason.message : String(reason)) || "Could not send this message";
        const queue = next.queuedMessages!.map(row => row.id === message.id ? { ...row, error } : row);
        next = { ...next, queuedMessages: queue, queueStatus: queue.every(row => row.error) ? "paused" : next.queueStatus };
      }
      live.value = this.save(
        { ...value, session: next, unconfirmedSteers: remaining.length ? remaining : undefined },
        { type: "steer.settled", messageId: message.id, accepted: !rejection },
      );
    };
    const pending = deliver().then(() => finish(), reason => finish({ reason })).catch(error => {
      active.persistenceFailed = true;
      console.error("Could not save the steer result:", error);
      void this.stopProvider(id, provider).catch(reason => console.error("Could not stop the provider:", reason));
    });
    active.steers.set(message.id, pending);
  }

  private async finishSteers(active: ActiveTurn): Promise<void> {
    active.sendEnded = true;
    active.acceptingSteers = false;
    if (!active.steers.size) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      await Promise.race([
        Promise.all(active.steers.values()),
        new Promise<void>(resolve => { timer = setTimeout(resolve, STEER_GRACE_MS); }),
      ]);
    } finally {
      clearTimeout(timer);
      active.steers.clear();
    }
  }

  private providerTurn(id: string, turn: ProviderTurn) {
    if (this.closing) {
      this.work.release(id);
      return () => {};
    }
    // Like the window runtime, join an accepted (even still starting) send.
    // Only the owner of the run can settle it or advance its queue.
    const owner = this.running.get(id);
    const runId = owner?.runId ?? randomUUID();
    if (owner) {
      owner.joined.push(turn);
    } else {
      const current = this.store.session(id);
      const session = turn.origin === "job"
        ? applyHarnessEvent(current.session, { type: "status", text: "Woken by a finished background job" })
        : current.session;
      const value = this.save({
        ...current, status: "running", runId,
        session: { ...session, busy: true, pendingQuestion: undefined },
      }, { type: "provider.turnStarted", origin: turn.origin });
      this.run(value, turn);
    }
    return (event: HarnessEvent) => this.event(id, runId, event);
  }

  private run(
    value: HostSession,
    prompt: string | null | ProviderTurn,
    intent?: "default" | "plan" | "build",
    attachments: Session["blocks"][number]["attachments"] = [],
    ownerSend = false,
    firstTurnTitle?: boolean,
  ): void {
    const { session, runId } = value;
    const provider = this.provider(session.harness);
    const agent = addedAgent(session.harness);
    const providerStarted = prompt !== null && typeof prompt === "object";
    const active: ActiveTurn = {
      runId: runId!, done: Promise.resolve(), cancelled: false, persistenceFailed: false, delivered: providerStarted,
      providerStart: providerStarted ? session.blocks.length : undefined, joined: [],
      acceptingSteers: providerStarted, steers: new Map(), missedSteers: new Map(),
    };
    this.running.set(session.id, active);
    this.live.set(session.id, { value, provider, events: [] });
    active.done = Promise.resolve()
      .then(async () => {
        let error: string | undefined;
        let interrupted = false;
        const onTurnResult: NonNullable<SendTurnInput["onTurnResult"]> = result => {
          active.sendEnded = true;
          active.acceptingSteers = false;
          if (result.status !== "completed") {
            interrupted ||= result.status === "interrupted" || result.status === "cancelled";
            error ??= result.error || active.error || `Provider turn ${result.status}.`;
          }
        };
        try {
          if (providerStarted) {
            onTurnResult(await prompt.done);
          } else if (!this.closing && !active.cancelled) {
            const prepared = await this.control.beforeTurn(session.id, prompt, ownerSend, active);
            await this.work.ready(session.id);
            if (this.closing || active.cancelled) {
              throw new Error("Turn stopped before provider startup");
            }
            if (agent && agent !== addedAgent(session.harness)) {
              throw new Error(addedAgent(session.harness) ? "This agent changed. Try again." : MISSING_AGENT);
            }
            // An agent missing at startup may have been added back since.
            if (this.pendingBindings.has(session.id)) {
              this.bindProvider(value);
            }
            // Naming helpers also receive the prompt, so wait for policy checks.
            if (firstTurnTitle !== undefined && prompt !== null) {
              this.generateFirstTurnNames(value, provider, prompt, firstTurnTitle);
            }
            const input: HarnessSessionInput = {
              sessionId: session.id,
              cwd: session.cwd,
              model: session.model,
              modelSettings: session.modelSettings,
              runtimeMode: session.runtimeMode,
              providerAccountId: session.providerAccountId,
              controlsAgents: !agent && this.control.orchestrator.run(session.id)?.status === "active",
              intent,
              onEvent: this.work.start(session.id, active, provider, event => this.event(session.id, runId!, event)),
            };
            if (prompt === null) await provider.compact!(input);
            else {
              await provider.send({
                ...input,
                text: prepared,
                onAccepted: () => { active.acceptingSteers = true; },
                onTurnResult: result => {
                  // A failed write also ends the turn, with the message unsent.
                  if (result.status === "completed") active.delivered = true;
                  onTurnResult(result);
                },
                attachments: prepareAttachments(attachments),
              });
              // An agent can report a failed turn and still end the send quietly.
              active.delivered ||= !error && !active.error;
            }
          }
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
        }
        // A message that failed, maybe before it reached the agent, must not free
        // the jobs of a planning turn to edit.
        if (typeof prompt === "string" && (intent === "plan" || active.delivered)) {
          if (intent) this.intents.set(session.id, intent);
          else this.intents.delete(session.id);
        }
        if (typeof prompt === "string" && active.delivered && !active.cancelled) this.ownerStopped.delete(session.id);
        // Stay running (also for stop, retire and delete) until no answer can
        // change the queue. Only the end of a turn starts the grace period.
        await this.finishSteers(active);
        // Keep even wakes that ended before the send. Iteration also picks
        // up turns that join while an earlier one is still settling, and
        // waits for approvals that a background job still needs.
        for (let i = 0; !active.cancelled && !this.closing && !active.persistenceFailed; i++) {
          if (i === active.joined.length) this.work.carryRequests(session.id);
          const joined = active.joined[i];
          if (!joined) break;
          onTurnResult(await joined.done);
        }
        error ??= active.error;
        if (active.persistenceFailed) {
          error ??= "Session storage failed during this turn. Inspect its work before continuing.";
        }
        // Keep the session running until the old process has stopped. Otherwise
        // a follow-up can race cleanup and have its newly spawned child killed.
        if (this.closing || active.cancelled || active.persistenceFailed ||
          (error && !provider.watchSession) || !this.work.keepAlive(session.id)) {
          this.work.forget(session.id);
          await this.stopProvider(session.id, provider);
        }
        this.flush(session.id);
        this.live.delete(session.id);
        const latest = this.store.session(session.id);
        if (latest.runId === runId) {
          const wasPaused = heldForOwner(latest.session);
          const wake = providerStarted ? { held: wasPaused } : active.wake && { held: active.wake.held && wasPaused };
          const continues = !!active.cutShort && !active.cancelled && !active.persistenceFailed &&
            // As below: nothing goes to an agent put in this one's place.
            agent === addedAgent(session.harness) &&
            // A wake or a job follows a message the agent already has. For any other,
            // check what will be saved: settling drops a reply that is only a stray mark.
            (active.cutShort === "job" ? resumable(latest)
              : continuable({ ...latest, session: stopStreaming(latest.session, Date.now()) }));
          const message = this.closing
            ? hostInterruptedMessage(this.closeReason, continues)
            : active.persistenceFailed
              ? "Session storage failed during this turn. Inspect its work before continuing."
              : active.cancelled
              ? "Stopped by you."
              : error;
          // A queued message may not be sent to a replacement agent.
          const clean = !active.cancelled && !error && !this.closing && !active.persistenceFailed &&
            !latest.unconfirmedSteers?.length && agent === addedAgent(session.harness);
          let next = this.settled(
            latest,
            this.closing || active.persistenceFailed || (interrupted && !active.cancelled) ? "interrupted" : "idle",
            message,
            undefined,
            active.cancelled,
          );
          if (continues) next.continueOnStart = this.continueMark(active.cutShort === "message" ? intent : this.intents.get(session.id), wake);
          // A clean turn after an error or usage limit (a retry) shows the
          // provider works again, so it releases the queue that was held.
          const queue = next.session.queuedMessages;
          if (clean) next.session.usageLimit = undefined;
          if (queue?.length) {
            const held = (providerStarted || active.wake?.held) && next.session.queueStatus === "paused";
            next.session.queueStatus = clean && !held && queue.some(row => !row.error) ? "active" : "paused";
            next.session.queueStopped = !clean || (held && next.session.queueStopped) ? true : undefined;
          }
          const settled = this.save(next, { type: "settled", error, cancelled: active.cancelled });
          // A user stop or failed turn keeps follow-ups queued; only a clean
          // idle settlement drains the head automatically.
          const drained = clean && settled.status === "idle";
          if (drained) queueMicrotask(() => this.tryDispatchQueuedFollowUp(session.id));
        }
        this.running.delete(session.id);
        // stop/forget releases callbacks and native resources; bind only retained
        // provider conversation identity for an explicit future follow-up.
        this.bindProvider(this.store.session(session.id));
        this.notifyCompletion(session.id, active, active.cancelled || interrupted ? "cancelled" : error ? "failed" : "completed", error);
      })
      .catch((error) => {
        active.error = error instanceof Error ? error.message : String(error);
        this.work.forget(session.id);
        clearTimeout(this.live.get(session.id)?.timer);
        console.error(
          "Session persistence failed; stopping its provider:",
          error instanceof Error ? error.message : "unknown error",
        );
        void provider.stop(session.id);
        this.retrySettlement(session.id, runId!, provider);
      });
  }

  private notifyCompletion(id: string, active: ActiveTurn | undefined, status: "completed" | "failed" | "cancelled", error?: string): void {
    if (active?.providerStart != null || active?.wake) {
      // A failed wake still pauses its lead. A pending submission callback
      // belongs to the queued send, and the worker already handed back.
      if (!this.control.completions.has(id)) this.control.settled(id, { status, text: "", error });
      return;
    }
    const worker = this.store.session(id);
    const { blocks, startedBy } = worker.session;
    const start = blocks.findLastIndex((block) => block.role === "user" && !block.draft && block.sentAt == null);
    this.control.settled(id, {
      status, text: blocks.slice(start + 1).findLast((block) => block.role === "assistant")?.text ?? "",
      ...(error ? { error } : {}),
    });
    if (!startedBy || startedBy === id) return;
    // It goes on at the next start and hands back then.
    if (worker.continueOnStart) return;
    try {
      const lead = this.session(startedBy);
      if (!lead || lead.movedTo || !this.control.canHandBack(lead, worker)) return;
      const outcome = this.closing || status === "cancelled" ? "stopped" : status === "failed" ? "failed" : "done";
      const meta = handbackFromWorker(worker.session, outcome, worker.updatedAt);
      this.flush(startedBy);
      const current = this.store.session(startedBy);
      const session = addHandback(current.session, meta, randomUUID());
      const saved = this.save({ ...current, session }, { type: "session.handback", workerId: id });
      const live = this.live.get(startedBy);
      if (live) live.value = saved;
    } catch {
      // A failed notification must not retry or change the worker's settlement.
      console.error("Could not deliver the worker handback");
    }
  }

  private event(id: string, runId: string, event: HarnessEvent): void {
    const live = this.live.get(id);
    if (!live || live.value.runId !== runId || live.value.status !== "running")
      return;
    if (event.type === "session.error" || event.type === "usage.limited" || event.type === "session.ended") {
      const active = this.running.get(id);
      if (active) {
        // Some adapters settle their send quietly when the transport dies.
        if (event.type === "session.ended") {
          active.error ??= event.code == null ? "Provider exited unexpectedly." : `Provider exited with code ${event.code}.`;
        } else {
          active.error = event.type === "session.error" ? event.message : active.error ?? "Usage limit reached.";
        }
      }
    }
    // A provider turn has no prompt block. Count its usage without overwriting
    // the previous prompt's metrics or assigning it a new provider turn id.
    const current = live.value.session;
    const session = this.running.get(id)?.providerStart != null && (event.type === "turn.metrics" || event.type === "turn.started")
      ? { ...applyHarnessEvent({ ...current, blocks: [] }, event), blocks: current.blocks }
      : applyHarnessEvent(current, event);
    if (session === live.value.session) {
      this.control.observe(id, event);
      return;
    }
    live.value = { ...live.value, session };
    this.control.observe(id, event);
    live.events.push(withoutCommand(event));
    if (!BATCHED.has(event.type))
      this.scheduledFlush(id, live.provider);
    else
      live.timer ??= setTimeout(
        () => this.scheduledFlush(id, live.provider),
        FLUSH_MS,
      );
  }

  private tryDispatchQueuedFollowUp(sessionId: string): void {
    const value = this.session(sessionId);
    if (!value || value.status !== "idle" || value.movedTo || this.running.has(sessionId) || this.closing) return;
    // An error holds only its own row, even after another clean turn.
    const head = queuedHead(value.session);
    if (!head || !canDispatchQueuedHead(value.session)) return;
    // The queued id was already used as the receipt for queueing it, so the
    // send gets its own command id; its user block keeps the queued id.
    try {
      const commandId = `queued-send:${createHash("sha256").update(head.id).digest("hex")}`;
      this.command({ type: "sendQueued", sessionId, messageId: head.id, commandId }, { queuedId: head.id });
    } catch (error) {
      console.error("Queued follow-up could not be sent:", error instanceof Error ? error.message : error);
    }
  }

  private settled(
    value: HostSession,
    status: "idle" | "interrupted",
    message?: string,
    endedAt = Date.now(),
    cancelled = false,
  ): HostSession {
    const stopped = stopStreaming(value.session, endedAt);
    const session = {
      ...stopped,
      blocks: stopped.blocks.map((block) =>
        block.role === "plan" && block.plan?.status === "building"
          ? {
              ...block,
              plan: {
                ...block.plan,
                status:
                  status === "idle" && !message
                    ? ("built" as const)
                    : ("ready" as const),
              },
            }
          : block,
      ),
    };
    // Tag the note so clients (the CLI's --wait) can tell a failed or stopped
    // turn from a status line. An error the harness already reported as an
    // error notice is not repeated.
    const last = session.blocks[session.blocks.length - 1];
    if (
      message &&
      !(last?.role === "system" && last.notice === "error" && last.text === message)
    )
      session.blocks.push({
        id: randomUUID(),
        role: "system",
        text: message,
        notice: status === "interrupted" || cancelled ? "interrupt" : "error",
        streaming: false,
      });
    // Startup, failed persistence and the post-turn timeout all recover the
    // same durable rows. An unrelated clean turn must never replay a steer.
    if (value.unconfirmedSteers?.length) {
      const uncertain = new Set(value.unconfirmedSteers);
      session.queuedMessages = session.queuedMessages?.map(row =>
        uncertain.has(row.id) ? { ...row, error: UNCONFIRMED } : row);
    }
    if (status === "interrupted" && session.queuedMessages?.length) {
      session.queueStatus = "paused";
      session.queueStopped = true;
    }
    return { ...value, status, session, unconfirmedSteers: undefined };
  }

  private continueMark(intent?: "default" | "plan" | "build", wake?: HostWake): HostSession["continueOnStart"] {
    return { ...(intent ? { intent } : {}), ...(wake ? { wake } : {}) };
  }

  /** An idle chat loses its jobs with the host. Say so, and have the next start pick them up. */
  private markBackgroundStopped(id: string): void {
    try {
      const value = this.store.session(id);
      const text = backgroundStoppedNote({ jobs: this.work.get(id), modelRuns: this.reports.get(id)?.runs });
      if (!text || value.continueOnStart || value.status !== "idle" || !resumable(value) || this.ownerStopped.has(id)) return;
      this.save({
        ...value,
        continueOnStart: this.continueMark(this.intents.get(id), { held: heldForOwner(value.session) }),
        session: {
          ...value.session,
          blocks: [...value.session.blocks, { id: randomUUID(), role: "system", text, notice: "interrupt", streaming: false }],
        },
      }, { type: "background.stopped" });
    } catch (error) {
      // The other chats still have to be marked and closed.
      console.error("Could not mark stopped background work:", error instanceof Error ? error.message : error);
    }
  }

  /**
   * Pick up the turns and background work a clean stop (a quit, an install, an
   * update) cut short, as the app does for the chats it runs. Call it once the host can serve.
   * A crash leaves no mark, so a turn that brings the host down never loops.
   */
  continueCutOff(): void {
    for (const id of this.revisions.keys()) {
      // One chat that cannot be read or saved must not hold up the others.
      try {
        const value = this.session(id);
        if (!value?.continueOnStart) continue;
        const { intent, wake } = value.continueOnStart;
        // Off before the send: whatever happens next, it is tried once.
        this.save({ ...value, continueOnStart: undefined }, { type: "continue" });
        if (value.status === "running" || !resumable(value)) continue;
        try {
          this.command({
            type: "send", commandId: randomUUID(), sessionId: id, keepDraft: true,
            // Only lost background work leaves a chat idle with a mark.
            text: value.status === "idle" ? BACKGROUND_CONTINUE_PROMPT : CONTINUE_PROMPT,
            ...(intent ? { intent } : {}),
          });
          const active = this.running.get(id);
          if (active) active.wake = wake;
        } catch (error) {
          const reason = error instanceof Error ? error.message : String(error);
          this.addRunLoadNotice(id, `Could not continue this turn by itself: ${reason}`);
          // Its starter was not told of the stop, as the turn was to go on. Before
          // a wake it already was: the message itself had ended.
          if (!wake) this.notifyCompletion(id, undefined, "failed", reason);
        }
      } catch (error) {
        console.error("Could not continue a chat:", error instanceof Error ? error.message : error);
      }
    }
  }

  async close(reason: HostStopReason = "stopped"): Promise<void> {
    this.closeReason = reason;
    this.closing = true;
    for (const [id, active] of this.running) {
      if (active.providerStart != null || (active.sendEnded && active.delivered)) {
        // It can also wait for a job's question, or for a wake that joined it.
        if (this.hasBackgroundWork(id) || this.work.holdsTurn(id)) active.cutShort = "job";
      } else if (!active.sendEnded && !active.joined.length) {
        // A message that a woken turn joined stays out: the output may be the
        // job's, with the message still unsent.
        active.cutShort = "message";
      }
    }
    // Before the providers stop: their jobs go with them, and one may be slow to end.
    const activeWork = new Set([...this.work.ids, ...this.reports.keys()]);
    for (const id of activeWork) {
      if (!this.running.has(id)) this.markBackgroundStopped(id);
    }
    this.control.stopping = true;
    this.control.orchestrator.suspend();
    this.secrets.clear();
    this.push.close();
    this.watches.close();
    this.mirror.close();
    clearInterval(this.rightsTimer);
    clearInterval(this.uploadTimer);
    this.terminals.closeAll();
    this.tunnels.closeAll();
    const copies = this.sources.stopAll();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    await Promise.all(
      [...this.live].map(([id, live]) =>
        this.stopProvider(id, live.provider),
      ),
    );
    await Promise.all([...this.running.values()].map((active) => active.done));
    // A running turn can have started jobs since.
    for (const id of [...this.work.ids, ...this.reports.keys()]) activeWork.add(id);
    await this.work.close();
    for (const id of activeWork) {
      this.clearReports(id);
      try {
        // Invalidate revisions still held by a connected reader across a restart.
        if (this.store.setRunning(id)) this.backgroundChanged(id);
      } catch (error) {
        console.error("Could not save stopped background work:", error instanceof Error ? error.message : error);
      }
    }
    await this.control.close();
    await copies;
    // Title and branch helpers run outside a turn; a pending one would keep
    // the host process alive until its own timeout (monocode-bugs#3).
    await Promise.all(
      [...Object.values(this.providers), ...this.agentProviders.values()].map((provider) =>
        provider?.shutdown?.().catch((error) =>
          console.error("[monocode] provider shutdown", error),
        ),
      ),
    );
  }
}

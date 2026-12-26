import { createHash, randomUUID } from "node:crypto";
import { realpath, stat } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { renameHostWorktreeBranch, resolveHostWorktree } from "./git-worktrees";
import {
  applyHarnessEvent,
  stopStreaming,
} from "../src/integrations/harness/core/apply";
import { resolveModel } from "../src/features/sessions/model/models";
import { isVisionImage } from "../src/features/sessions/model/attachments";
import type {
  HarnessEvent,
  HarnessSessionInput,
} from "../src/integrations/harness/core/types";
import {
  HARNESS_LABEL,
  RUNTIME_MODES,
  HARNESSES,
  canReplaceSessionTitle,
  formatSessionTitle,
  titleFromPrompt,
  type Session,
} from "../src/features/sessions/model/session";
import { namedWorktreeBranch } from "../src/features/source-control/model/worktrees";
import {
  canDispatchQueuedHead,
  dequeueQueuedMessage,
} from "../src/features/sessions/model/messageQueue";
import {
  hostInterruptedMessage,
  HOST_ACCOUNT_ID,
  movedMessage,
  isRemoteProvider,
  type HostBoot,
  type HostStopReason,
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
import { parseRemoteAttachments, resolveAttachments } from "./attachments";
import { SessionWatches } from "./session-watch";
import { NodeMirror, readLooks, withoutClients } from "./node-mirror";
import { accountEnv } from "./accounts";
import { checkout, fromHome, PhoneAccess, real } from "./access";
import { EngineControl, type EngineControlOptions } from "./orchestration";
import { ProjectSources } from "./project-sources";
import { Terminals } from "./terminals";
import { runReviewText } from "./orchestration-review";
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
          settings.allowedHarnesses.some((id) => !HARNESSES.includes(id as never))))) {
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
  if (v.type === "send" || v.type === "draft") {
    const attachments = parseRemoteAttachments(v.attachments);
    if (
      typeof v.text !== "string" ||
      v.text.length > 256_000 ||
      v.text.includes("\0") ||
      (!v.text.trim() &&
        attachments.length === 0 &&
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

function listKey(value: HostSession): string {
  // The line changes all the time while a chat runs.
  const { revision: _revision, updatedAt: _updatedAt, line: _line, ...rest } = summary(value);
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

export class HostEngine {
  readonly control: EngineControl;
  readonly secrets = new SecretResolver();
  readonly mirror: NodeMirror;
  /** Git steps that run now. No chat starts in a checkout while one changes it. */
  private readonly gitSteps = new Set<{ projectId: string; folder?: string }>();
  /** Steps that run now and are in no chat's way, such as a push. */
  private steps = 0;
  private running = new Map<
    string,
    { runId: string; done: Promise<void>; cancelled: boolean; persistenceFailed: boolean; error?: string }
  >();
  /** Running sessions, including streamed events not yet written to disk. */
  private live = new Map<
    string,
    {
      value: HostSession;
      events: HarnessEvent[];
      timer?: ReturnType<typeof setTimeout>;
    }
  >();
  private retryTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private closing = false;
  private closeReason: HostStopReason = "stopped";
  private listRevision = 1;
  private revisions = new Map<string, number>();
  private watches = new SessionWatches();
  readonly terminals = new Terminals();
  /** Shown in the window here too, like a project the command line opened. */
  /** Projects left out of a phone's list because their folder was gone. */
  private readonly missing = new Set<string>();
  readonly sources = new ProjectSources((cwd) => this.openProject(cwd, "cli"));
  /** The command line removes a phone in the database only. */
  private readonly rightsTimer = setInterval(() => this.endUnallowed(), 15_000).unref();

  constructor(
    readonly store: HostStore,
    private readonly providers: Partial<Record<RemoteProvider, HostProvider>>,
    readonly boot: HostBoot = { bootId: randomUUID(), startedAt: Date.now() },
    controlOptions: EngineControlOptions = {},
  ) {
    this.mirror = new NodeMirror(store.db.location() ? store.directory : undefined, () => {
      this.listRevision++;
      this.watches.notify();
    }, parseCommand);
    // Provider dispatch is not transactional with SQLite. Never replay a send
    // automatically after a crash; its external effects may already exist.
    const sessions = store.sessions();
    for (const value of sessions) {
      this.revisions.set(value.session.id, value.revision);
    }
    for (const value of sessions) {
      if (value.status === "running") {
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

  sessions(): HostSession[] {
    return this.store.sessions().map((value) => this.live.get(value.session.id)?.value ?? value);
  }

  async stopSession(id: string): Promise<void> {
    const value = this.session(id);
    if (!value) {
      return;
    }
    const active = this.running.get(id);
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
    } else {
      await this.provider(value.session.harness).stop(id);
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
    if (added || back || this.mirror.removedAt[project.id] !== undefined) this.listsChanged();
    return project;
  }

  /** Ends the terminals and copies of devices that are gone, or may not have them any more. */
  endUnallowed(): void {
    const having = new Set([...this.terminals.devices(), ...this.sources.devices()]);
    if (!having.size) return;
    const allowed = new Map(this.store.devices()
      .filter(({ rights }) => !rights || rights.includes("full")).map(({ id, rights }) => [id, rights]));
    for (const device of having) {
      if (allowed.has(device)) {
        const rights = allowed.get(device);
        const access = rights && new PhoneAccess(this.store, this.mirror, rights);
        // One in a folder it may not see any more. This also ends a read that waits for output.
        for (const { id, cwd } of access ? this.terminals.list(device) : []) {
          if (access!.hides(cwd)) this.terminals.close(device, id);
        }
        continue;
      }
      this.terminals.closeAll(device);
      void this.sources.stopAll(device);
    }
  }

  /** What phones may see changed, so each has to ask for its lists again. */
  listsChanged(): void {
    this.listRevision++;
    this.watches.notify();
  }

  /** Takes in what a MonoCode window has open. The projects of the window on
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
    const removed = this.mirror.removedAt;
    const activity = Object.keys(removed).length ? this.store.projectActivity() : undefined;
    const exists = await Promise.all(projects.map(async ({ id, cwd }) => {
      const found = await stat(cwd).then(info => info.isDirectory(), () => false);
      // At once: it can be opened again while the other folders are looked up.
      if (!found) this.missing.add(id);
      return found;
    }));
    return projects.filter(({ id, createdAt }, i) => {
      if (!exists[i]) return false;
      const at = removed[id];
      return at === undefined || (createdAt ?? 0) > at || (activity?.get(id) ?? 0) > at ||
        this.mirror.windowSummaries(id).some(chat => chat.updatedAt > at);
    });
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
      session.status === "running" && (folder === undefined || sameCheckout(session, folder));
    if (
      this.store.summaries(projectId).some(running) ||
      (folder !== undefined && this.mirror.windowChats().some(running))
    )
      throw new Error(
        "Wait for running host sessions before switching branches",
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
    const provider = this.provider(session.harness);
    const owner = this.store.providerAccount(session.id) ?? session.providerAccountId ?? "default";
    provider.bind(session.id, session.providerSessionId, session.cwd, owner);
  }

  private save(value: HostSession, event: unknown): HostSession {
    const previous = this.store.session(value.session.id);
    const saved = this.store.transaction(() => {
      const saved = this.store.save(
        { ...value, revision: value.revision + 1, updatedAt: Date.now() },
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
    this.revisions.set(value.session.id, value.revision);
    // The list shows each session's summary; any change in it but the
    // revision and time stamp (status, title, needs-you, draft ...) is a list change.
    const removed = this.mirror.removedAt[value.projectId];
    if (!previous || listKey(previous) !== listKey(value) ||
      (removed !== undefined && previous.updatedAt <= removed && value.updatedAt > removed)) {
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
    return this.running.size + this.gitSteps.size + this.steps + this.terminals.inUseCount + this.sources.runningCount +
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
    this.control.grants.revoke(id);
    this.revisions.delete(id);
    this.listRevision++;
    this.watches.notify();
  }

  updateSession(id: string, patch: Parameters<HostStore["updateSession"]>[1]) {
    this.flush(id);
    const previous = this.store.session(id);
    const summary = this.store.updateSession(id, patch);
    this.changed(this.store.session(id), previous);
    const live = this.live.get(id);
    if (live) live.value = this.store.session(id);
    if (patch.archived) {
      if (this.session(id)?.status === "running") {
        void this.stopSession(id).catch((error) => console.error("Could not stop archived session:", error));
      } else {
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
    live.value = this.save(live.value, { type: "events", events });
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
      void provider.stop(id);
    }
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
          this.notifyCompletion(id, active?.cancelled ? "cancelled" : "failed",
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
  }): CommandReceipt {
    if (this.closing) throw new Error("Host is stopping");
    const command = parseCommand(raw);
    if (command.commandId.startsWith("queued-send:") && !internal?.queuedId)
      throw new Error("Command IDs starting with queued-send: are reserved");
    const patch = command.type === "create" ? internal?.sessionPatch : undefined;
    // The launch builds a fresh lead timestamp on each retry. Only the role is requested.
    const sessionPatch = patch && { ...patch, lead: patch.lead && { ...patch.lead, since: undefined } };
    const signature = createHash("sha256")
      .update(JSON.stringify({ ...command, sessionPatch }))
      .digest("hex");
    const recorded = this.store.receipt(command.commandId, signature);
    if (recorded) return recorded;
    if ((command.type === "send" || command.type === "compact") && !internal?.managed) {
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
        this.provider(command.harness);
        if (command.orchestrate && !this.control.options.cliPath) {
          throw new Error("Background orchestration requires serve --cli-path <path>");
        }
        accountEnv(this.store.directory, command.harness, command.accountId);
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
        if (value.movedTo && ["send", "draft", "compact", "configure", "retire"].includes(command.type)) {
          throw new Error(movedMessage(value.movedTo));
        }
        if (
          (command.type === "send" || command.type === "compact") &&
          this.gitStepIn(value.projectId, value.session.worktreeCwd ?? value.session.cwd)
        )
          throw new Error("Wait for the branch switch to finish");
        const provider = this.provider(value.session.harness);
        if (command.type === "retire") {
          if (value.status === "running") {
            throw new Error("Stop the turn before moving this session");
          }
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
        } else if (command.type === "send" || command.type === "compact") {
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
          const queued =
            command.type === "send"
              ? value.session.queuedMessages?.find(
                  (message) => message.id === (internal?.queuedId ?? command.commandId),
                )
              : undefined;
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
              HARNESS_LABEL[value.session.harness],
            );
          const model = resolveModel(
            value.session.harness,
            value.session.model,
          );
          const sessionForSend = queued
            ? dequeueQueuedMessage(value.session, queued.id)
            : value.session;
          // Only a direct owner submission replaces the composer's unsent draft.
          const keepDraft = !draft && (internal?.agent || internal?.managed || !!internal?.queuedId);
          value = {
            ...value,
            status: "running",
            runId,
            session: {
              ...sessionForSend,
              busy: true,
              pendingQuestion: undefined,
              title:
                firstTurn && placeholderTitle
                  ? titleFromPrompt(
                      command.text,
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
                  text: command.type === "compact" ? "/compact" : command.text,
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
              command.type === "compact" ? null : command.text,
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
          if (command.type === "cancel") {
            effect = () => {
              const active = this.running.get(command.sessionId);
              if (active) active.cancelled = true;
              if (!this.control.completions.has(command.sessionId)) {
                this.control.pauseLead(command.sessionId, "The lead was stopped. Send a new turn to resume its retained workers.");
              }
              const fallback = setTimeout(() => {
                if (this.running.get(command.sessionId) === active) {
                  void provider.stop(command.sessionId).catch((error) => console.error("Could not stop cancelled provider:", error));
                }
              }, 2_000);
              void active?.done.finally(() => clearTimeout(fallback));
              void provider
                .cancel(command.sessionId)
                .catch(() => provider.stop(command.sessionId));
            };
          } else if (command.type === "approve") {
            const pending = value.session.blocks.some(
              (block) =>
                block.approval?.requestId === command.requestId &&
                !block.approval.decided,
            );
            if (!pending) throw new Error("Approval is already resolved");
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
        { type: "command", command },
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
    message: string,
    generateTitle: boolean,
  ): void {
    const provider = this.provider(value.session.harness);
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

  private run(
    value: HostSession,
    prompt: string | null,
    intent?: "default" | "plan" | "build",
    attachments: Session["blocks"][number]["attachments"] = [],
    ownerSend = false,
    firstTurnTitle?: boolean,
  ): void {
    const { session, runId } = value;
    const provider = this.provider(session.harness);
    const active = { runId: runId!, done: Promise.resolve(), cancelled: false, persistenceFailed: false, error: undefined as string | undefined };
    this.running.set(session.id, active);
    this.live.set(session.id, { value, events: [] });
    active.done = Promise.resolve()
      .then(async () => {
        let error: string | undefined;
        let interrupted = false;
        try {
          if (!this.closing && !active.cancelled) {
            const prepared = await this.control.beforeTurn(session.id, prompt, ownerSend);
            if (this.closing || active.cancelled) {
              throw new Error("Turn stopped before provider startup");
            }
            // Naming helpers also receive the prompt, so wait for policy checks.
            if (firstTurnTitle !== undefined && prompt !== null) {
              this.generateFirstTurnNames(value, prompt, firstTurnTitle);
            }
            const input: HarnessSessionInput = {
              sessionId: session.id,
              cwd: session.cwd,
              model: session.model,
              modelSettings: session.modelSettings,
              runtimeMode: session.runtimeMode,
              providerAccountId: session.providerAccountId,
              controlsAgents: this.control.orchestrator.run(session.id)?.status === "active",
              intent,
              onEvent: (event) => this.event(session.id, runId!, event),
            };
            if (prompt === null) await provider.compact!(input);
            else
              await provider.send({
                ...input,
                text: prepared,
                onTurnResult: (result) => {
                  if (result.status !== "completed") {
                    interrupted = result.status === "interrupted" || result.status === "cancelled";
                    error = result.error || active.error || `Provider turn ${result.status}.`;
                  }
                },
                attachments: attachments?.map((file) =>
                  isVisionImage(file.mimeType) &&
                  file.path &&
                  file.size <= 20 * 1024 * 1024
                    ? {
                        ...file,
                        data: readFileSync(file.path).toString("base64"),
                      }
                    : file,
                ),
              });
          }
        } catch (reason) {
          error = reason instanceof Error ? reason.message : String(reason);
        }
        error ??= active.error;
        if (active.persistenceFailed) {
          error ??= "Session storage failed during this turn. Inspect its work before continuing.";
        }
        // Keep the session running until the old process has stopped. Otherwise
        // a follow-up can race cleanup and have its newly spawned child killed.
        await provider.stop(session.id);
        this.flush(session.id);
        this.live.delete(session.id);
        const latest = this.store.session(session.id);
        if (latest.runId === runId) {
          const message = this.closing
            ? hostInterruptedMessage(this.closeReason)
            : active.persistenceFailed
              ? "Session storage failed during this turn. Inspect its work before continuing."
              : active.cancelled
              ? "Stopped by you."
              : error;
          const clean = !active.cancelled && !error && !this.closing && !active.persistenceFailed;
          let next = this.settled(
            latest,
            this.closing || active.persistenceFailed || (interrupted && !active.cancelled) ? "interrupted" : "idle",
            message,
            undefined,
            active.cancelled,
          );
          // A clean turn after an error or usage limit (a retry) shows the
          // provider works again, so it releases the queue that was held.
          if (!clean && next.session.queuedMessages?.length) {
            next.session.queueStatus = "paused";
          } else if (clean && (next.session.queueStatus === "paused" || next.session.usageLimit)) {
            next = {
              ...next,
              session: {
                ...next.session,
                usageLimit: undefined,
                queueStatus: next.session.queuedMessages?.length ? "active" : undefined,
              },
            };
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
        this.notifyCompletion(session.id, active.cancelled || interrupted ? "cancelled" : error ? "failed" : "completed", error);
      })
      .catch((error) => {
        active.error = error instanceof Error ? error.message : String(error);
        clearTimeout(this.live.get(session.id)?.timer);
        console.error(
          "Session persistence failed; stopping its provider:",
          error instanceof Error ? error.message : "unknown error",
        );
        void provider.stop(session.id);
        this.retrySettlement(session.id, runId!, provider);
      });
  }

  private notifyCompletion(id: string, status: "completed" | "failed" | "cancelled", error?: string): void {
    const worker = this.store.session(id);
    const { blocks, startedBy } = worker.session;
    const start = blocks.findLastIndex((block) => block.role === "user" && !block.draft);
    this.control.settled(id, {
      status, text: blocks.slice(start + 1).findLast((block) => block.role === "assistant")?.text ?? "",
      ...(error ? { error } : {}),
    });
    if (!startedBy || startedBy === id) return;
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
    const session = applyHarnessEvent(live.value.session, event);
    if (session === live.value.session) {
      this.control.observe(id, event);
      return;
    }
    live.value = { ...live.value, session };
    this.control.observe(id, event);
    live.events.push(event);
    if (!BATCHED.has(event.type))
      this.scheduledFlush(id, this.provider(session.harness));
    else
      live.timer ??= setTimeout(
        () => this.scheduledFlush(id, this.provider(session.harness)),
        FLUSH_MS,
      );
  }

  private tryDispatchQueuedFollowUp(sessionId: string): void {
    const value = this.store.session(sessionId);
    if (value.status !== "idle" || this.running.has(sessionId)) return;
    if (!canDispatchQueuedHead(value.session)) return;
    const head = value.session.queuedMessages![0]!;
    // The queued id was already used as the receipt for queueing it, so the
    // send gets its own command id; its user block keeps the queued id.
    try {
      this.command(
        {
          type: "send",
          // Bounded and distinct from any id a client could send as-is.
          commandId: `queued-send:${createHash("sha256").update(head.id).digest("hex")}`,
          sessionId,
          text: head.text,
          // The stored copies carry a host path; the command takes only the refs.
          ...(head.attachments?.length
            ? { attachments: head.attachments.map(({ id, name, mimeType, kind, size }) => ({ id, name, mimeType, kind, size })) }
            : {}),
          ...(head.intent ? { intent: head.intent } : {}),
        },
        { queuedId: head.id },
      );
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
    return { ...value, status, session };
  }

  async close(reason: HostStopReason = "stopped"): Promise<void> {
    this.closeReason = reason;
    this.closing = true;
    this.control.stopping = true;
    this.control.orchestrator.suspend();
    this.secrets.clear();
    this.watches.close();
    this.mirror.close();
    clearInterval(this.rightsTimer);
    this.terminals.closeAll();
    const copies = this.sources.stopAll();
    for (const timer of this.retryTimers.values()) clearTimeout(timer);
    this.retryTimers.clear();
    await Promise.all(
      [...this.running.keys()].map((id) =>
        this.provider(this.store.session(id).session.harness).stop(id),
      ),
    );
    await Promise.all([...this.running.values()].map((active) => active.done));
    await this.control.close();
    await copies;
    // Title and branch helpers run outside a turn; a pending one would keep
    // the host process alive until its own timeout (monocode-bugs#3).
    await Promise.all(
      Object.values(this.providers).map((provider) =>
        provider.shutdown?.().catch((error) =>
          console.error("[monocode] provider shutdown", error),
        ),
      ),
    );
  }
}

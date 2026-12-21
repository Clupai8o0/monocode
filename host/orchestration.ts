import { randomUUID } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { dirname, join } from "node:path";
import { Orchestrator, type ControlOutcome, type OrchestrationHost } from "../src/features/orchestration/model/orchestration";
import { HARNESSES, type HarnessId } from "../src/features/sessions/model/session";
import { modelsFor } from "../src/features/sessions/model/models";
import { setHarnessAvailability } from "../src/integrations/harness/core/availabilityState";
import type { HarnessEvent } from "../src/integrations/harness/core/types";
import type { HostSession, RemoteProvider } from "../src/features/connections/model/protocol";
import type { HostEngine } from "./engine";
import { ControlGrants } from "./control-grants";
import type { ControlCall } from "./control-server";
import { HostOperatorPolicy, operatorSessionProject } from "./operator-policy";
import { operatorProject, operatorProjectClientSync, operatorReach, operatorVerifyCommand, withCanonicalPathsSync, type OperatorPolicy } from "../src/features/agent-app/model/operatorPolicy";
import { orchestrationStorage } from "./orchestration-storage";
import { OrchestrationWorktrees } from "./orchestration-worktrees";
import { handleEngineApp } from "./agent-app";
import { accountEnv, listAccounts } from "./accounts";
import { orchestrationProjectCwd, orchestrationCheckoutCwd } from "../src/features/orchestration/model/orchestrationState";
import { runVerifyCommand } from "./orchestration-verify";
import { buildRunModelRoles } from "../src/features/orchestration/model/runModelRoles";
import { CLIENT_HARNESSES } from "../src/features/orchestration/model/modelRoles";
import { freshReading, meterCandidate, parseRoutingSettings } from "../src/features/orchestration/model/routingPolicy";
import { pickAccount } from "../src/features/providers/model/accountPick";
import { headroomReset, parseQuotaSnapshot, snapshotQuotaUntil, snapshotRouting, type MeterRouting, type RoutingAccounts } from "../src/features/providers/model/harnessQuotaSnapshot";

/** Keep the lead's login. Only Auto account may move it: off a login that is out, or onto a plan to use up. */
function roleAccount(routing: MeterRouting, harness: HarnessId, inherited?: string) {
  if (harness !== "claude" && harness !== "codex") return inherited;
  if (!routing.auto[harness]) return inherited;
  const { meters, settings, now } = routing;
  const candidates = (meters[harness] ?? []).map((m) =>
    meterCandidate(m, settings.reserve[harness]?.keep, settings, now),
  );
  const current = candidates.find((c) => c.id === (inherited ?? "default"));
  const unavailable = current?.blocked || current?.headroom === 0;
  const pick = pickAccount({ provider: harness, candidates, role: "worker", now });
  if (!unavailable && !candidates.find((c) => c.id === pick?.id)?.burnUntil) return inherited;
  return pick?.id ?? inherited;
}

/** Slot 11c: the window's quota snapshot, written beside the Operator policy. */
export function engineModelUsage(
  policyPath: string | undefined, cwd?: string, policy?: OperatorPolicy["routing"], directory?: string,
  accounts?: RoutingAccounts,
) {
  let snapshot = null;
  try {
    if (policyPath) snapshot = parseQuotaSnapshot(readFileSync(join(dirname(policyPath), "harness-quota.json"), "utf8"));
  } catch {
    // No window has written a snapshot yet.
  }
  const now = Date.now();
  // Window profiles are not necessarily registered on this host.
  if (directory && snapshot?.meters) {
    const accounts = listAccounts(directory);
    for (const h of ["claude", "codex"] as const) {
      const rows = snapshot.meters[h];
      if (rows) snapshot.meters[h] = rows.filter((m) =>
        m.id === "default" || accounts.some((a) => a.provider === h && a.id === m.id),
      );
    }
  }
  const routing = snapshotRouting(snapshot, now, cwd, parseRoutingSettings(policy), accounts);
  const quotaUntil = snapshot
    ? (harness: HarnessId, model?: string) => {
        const until = snapshotQuotaUntil(snapshot, harness, model, now, cwd);
        if (until !== undefined || (harness !== "claude" && harness !== "codex")) return until;
        const accounts = routing.meters[harness];
        if (accounts?.length && accounts.every((m) => m.blocked || m.headroom === 0)) {
          const usable = accounts.filter((m) => !m.blocked);
          const resets = usable.map(headroomReset)
            .filter((reset): reset is number => reset != null && reset > now);
          if (resets.length) return Math.min(...resets);
          if (usable.every((m) => freshReading(m.updatedAt, now))) return null;
        }
        return undefined;
      }
    : undefined;
  return { quotaUntil, routing, accountFor: (h: HarnessId, inherited?: string) => roleAccount(routing, h, inherited) };
}

export function engineQuotaUntil(policyPath: string | undefined, cwd?: string) {
  return engineModelUsage(policyPath, cwd).quotaUntil;
}

// A path that cannot be resolved is compared as written, like the window does.
function canonicalPath(path: string): string {
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

function clientWorkspace(policy: OperatorPolicy, project: string, checkout: string): boolean {
  return operatorProjectClientSync(policy, project, canonicalPath) ||
    (checkout !== project && operatorProjectClientSync(policy, checkout, canonicalPath));
}

export type EngineControlOptions = {
  cliPath?: string;
  operatorPolicyPath?: string;
  availableProviders?: RemoteProvider[];
};

/** The only adapter between a background run and its engine-owned sessions. */
export class EngineOrchestrationHost implements OrchestrationHost {
  readonly worktrees: OrchestrationWorktrees;

  constructor(private readonly engine: HostEngine, private readonly control: EngineControl) {
    this.worktrees = new OrchestrationWorktrees(engine.store.directory);
  }

  session(id: string) {
    const value = this.engine.session(id);
    if (!value) {
      return undefined;
    }
    // Providers use cwd for execution. The orchestrator expects the project and checkout separately.
    const session = value.session.worktreeCwd
      ? { ...value.session, cwd: this.engine.store.project(value.projectId).cwd }
      : value.session;
    // Acceptance already marks a turn busy; its provider hasn't started yet.
    return this.control.startingLeads.has(id) ? { ...session, busy: false } : session;
  }
  sessions() { return this.engine.sessions().map((value) => value.session); }
  choices() { return this.control.choices(); }
  loadChoices() { return this.control.loadCatalog(); }
  /** Slot 8b: the same table the window reads; quota skips come from the window's snapshot (11c). */
  modelRoles(run: Parameters<NonNullable<OrchestrationHost["modelRoles"]>>[0], review = false) {
    const policy = this.control.policy.read();
    const cwd = orchestrationProjectCwd(run);
    const lead = review ? undefined : this.engine.session(run.leadId);
    const inherited = lead && { [lead.session.harness]: lead.accountId };
    const { quotaUntil, routing } = this.control.modelUsage(cwd, policy, { inherited });
    return buildRunModelRoles(policy, cwd, clientWorkspace(policy, cwd, orchestrationCheckoutCwd(run)), this.control.choices(), quotaUntil, routing);
  }
  verifyCommand(run: Parameters<NonNullable<OrchestrationHost["verifyCommand"]>>[0]) {
    // Same rule order as the window and Rust; a symlinked rule applies at the real path.
    return operatorVerifyCommand(this.control.policy.read(), orchestrationProjectCwd(run), canonicalPath);
  }
  runVerify(run: Parameters<NonNullable<OrchestrationHost["runVerify"]>>[0], task: Parameters<NonNullable<OrchestrationHost["runVerify"]>>[1], command: string, signal: AbortSignal) {
    const worker = this.engine.session(task.sessionId);
    return runVerifyCommand(task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run), command, {
      ...process.env, MONOCODE_HOST: "1", ...accountEnv(this.engine.store.directory, task.harness, worker?.accountId),
      ...this.control.childEnv(task.sessionId),
    }, signal);
  }
  taskDiff(...args: Parameters<NonNullable<OrchestrationHost["taskDiff"]>>) { return this.worktrees.diff(...args); }
  runReview(run: Parameters<NonNullable<OrchestrationHost["runReview"]>>[0], task: Parameters<NonNullable<OrchestrationHost["runReview"]>>[1], reviewer: Parameters<NonNullable<OrchestrationHost["runReview"]>>[2], prompt: string, signal: AbortSignal) {
    const usage = this.control.modelUsage(orchestrationProjectCwd(run), this.control.policy.read());
    return this.engine.runTextPrompt(reviewer.harness, {
      providerAccountId: usage.accountFor(reviewer.harness),
      cwd: task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run), model: reviewer.model,
      prompt, intent: "plan", ephemeral: true, signal, timeoutMs: 10 * 60_000,
    });
  }
  async createWorker(run: Parameters<OrchestrationHost["createWorker"]>[0], task: Parameters<OrchestrationHost["createWorker"]>[1]) {
    if (this.control.stopping) {
      throw new Error("Host is stopping");
    }
    // Retained tasks can predate the current project policy.
    if (!CLIENT_HARNESSES.includes(task.harness) &&
      clientWorkspace(this.control.policy.read(), orchestrationProjectCwd(run), orchestrationCheckoutCwd(run))) {
      throw new Error(`Harness "${task.harness}" is not allowed in a client project.`);
    }
    const prepared = await this.worktrees.prepare(run, task);
    const lead = this.engine.session(run.leadId)!;
    const inherited = task.harness === lead.session.harness ? lead.accountId : undefined;
    const accountId = task.role
      ? this.control.modelUsage(orchestrationProjectCwd(run), this.control.policy.read()).accountFor(task.harness, inherited)
      : inherited;
    this.engine.command({
      type: "create", commandId: `worker-create-${task.sessionId}`, projectId: lead.projectId,
      worktreeCwd: prepared.workspace.checkoutCwd, harness: task.harness,
      model: task.model, modelSettings: task.modelSettings ?? {}, runtimeMode: lead.session.runtimeMode,
      accountId,
    }, { sessionId: task.sessionId, orchestrationLeadId: run.leadId });
    return prepared;
  }
  integrateWorker(...args: Parameters<OrchestrationHost["integrateWorker"]>) { return this.worktrees.integrate(...args); }
  cleanupWorker(...args: Parameters<OrchestrationHost["cleanupWorker"]>) { return this.worktrees.cleanup(...args); }
  submit(id: string, text: string, done: (outcome: ControlOutcome) => void): void {
    if (this.control.stopping) {
      throw new Error("Host is stopping");
    }
    this.control.completions.set(id, done);
    try {
      this.engine.command({ type: "send", commandId: randomUUID(), sessionId: id, text }, { managed: true });
    } catch (error) {
      this.control.completions.delete(id);
      throw error;
    }
  }
  async stop(id: string): Promise<void> {
    if (!this.control.startingLeads.has(id)) {
      await this.engine.stopSession(id);
    }
  }
  async steer(): Promise<void> {
    throw new Error("Steering is not available for background workers yet; use message after it stops");
  }
  respondApproval(id: string, requestId: number, decision: "allow" | "deny"): void {
    const runId = this.engine.session(id)?.runId;
    this.engine.command({ type: "approve", commandId: randomUUID(), sessionId: id, runId, requestId, decision });
  }
  answerQuestion(id: string, requestId: number, reply: Parameters<OrchestrationHost["answerQuestion"]>[2]): void {
    const runId = this.engine.session(id)?.runId;
    this.engine.command({ type: "answer", commandId: randomUUID(), sessionId: id, runId, requestId, reply });
  }
}

export class EngineControl {
  modelUsage(cwd: string, policy: OperatorPolicy, accounts?: RoutingAccounts) {
    return engineModelUsage(this.options.operatorPolicyPath, cwd, policy.routing, this.engine.store.directory, accounts);
  }

  readonly orchestrator: Orchestrator;
  readonly grants: ControlGrants;
  readonly ready: Promise<void>;
  readonly completions = new Map<string, (outcome: ControlOutcome) => void>();
  readonly policy: HostOperatorPolicy;
  endpoint = "";
  readonly startingLeads = new Set<string>();
  stopping = false;
  private available: RemoteProvider[];
  private transitions = new Set<Promise<void>>();

  constructor(private readonly engine: HostEngine, readonly options: EngineControlOptions, providers: RemoteProvider[]) {
    this.available = options.availableProviders ?? providers;
    setHarnessAvailability(Object.fromEntries(HARNESSES.map((id) => [id, this.available.includes(id)])) as Record<HarnessId, boolean>);
    this.policy = new HostOperatorPolicy(options.operatorPolicyPath);
    this.orchestrator = new Orchestrator(orchestrationStorage(engine.store.directory, options.cliPath));
    this.orchestrator.bind(new EngineOrchestrationHost(engine, this));
    this.grants = new ControlGrants((id, namespace) => {
      const session = engine.session(id);
      if (!session || session.movedTo) {
        return false;
      }
      if (namespace === "control") {
        return !session.session.orchestrationLeadId && !!this.orchestrator.run(id);
      }
      if (session.status !== "running" || this.stopping) {
        return false;
      }
      try {
        const policy = this.policy.read();
        return [engine.store.project(session.projectId).cwd, operatorSessionProject(engine.store, session, policy).cwd, session.session.cwd]
          .every((cwd) => operatorProject(policy, cwd).operator);
      } catch (error) {
        // A malformed policy cannot grant cross-project access; the dispatcher
        // reports the parse error there, while own-project calls still work.
        if (!(error instanceof Error)) {
          throw error;
        }
        return true;
      }
    });
    this.ready = Promise.resolve().then(async () => {
      for (const value of engine.store.sessions()) {
        if (!value.session.orchestrationLeadId) {
          await this.orchestrator.hydrate(value.session.id);
        }
      }
    });
    // Startup callers await ready; retain a rejection handler until they do.
    void this.ready.catch((error) => console.error("Could not load background orchestration:", error));
  }

  /** Set by the server: runs model discovery, which fills modelsFor. */
  catalog?: () => Promise<unknown>;

  choices() {
    return this.available.map((harness) => ({ harness, models: modelsFor(harness) }));
  }

  async loadCatalog() {
    try {
      await this.catalog?.();
    } catch (error) {
      // A provider that fails discovery just offers no models.
      console.debug("[monocode] model catalog unavailable:", error instanceof Error ? error.message : String(error));
    }
  }

  /** A worker can finish long after the Operator policy that permitted its launch changed. */
  canHandBack(lead: HostSession, worker: HostSession): boolean {
    const policy = withCanonicalPathsSync(this.policy.read(), canonicalPath);
    const from = operatorSessionProject(this.engine.store, lead, policy).cwd;
    const to = operatorSessionProject(this.engine.store, worker, policy).cwd;
    return operatorProject(policy, from).operator && operatorProject(policy, canonicalPath(from)).operator &&
      !operatorReach(policy, from, to) && !operatorReach(policy, canonicalPath(from), canonicalPath(to));
  }

  async beforeTurn(id: string, text: string | null, ownerSend = false): Promise<string> {
    await this.ready;
    if (this.stopping) {
      throw new Error("Host is stopping");
    }
    const value = this.engine.session(id)!;
    const run = this.orchestrator.run(id);
    const client = (value.orchestrate || value.session.lead) &&
      clientWorkspace(this.policy.read(), this.engine.store.project(value.projectId).cwd, value.session.cwd);
    if (client && !CLIENT_HARNESSES.includes(value.session.harness)) {
      throw new Error(`Harness "${value.session.harness}" is not allowed in a client project.`);
    }
    // A new owner-authenticated send is an explicit resume; boot alone never replays work.
    if (value.orchestrate && (!run || (run.status === "paused" && ownerSend))) {
      this.startingLeads.add(id);
      try {
        const requested = value.orchestrate.allowedHarnesses ?? this.available;
        const allowed = client ? requested.filter((harness) => CLIENT_HARNESSES.includes(harness)) : requested;
        await this.orchestrator.start(id, allowed, value.orchestrate.maxWorkers ?? 3);
      } finally {
        this.startingLeads.delete(id);
      }
    }
    if (value.orchestrate && this.orchestrator.run(id)?.status === "paused") {
      throw new Error("Resume or stop orchestration before sending the lead another turn.");
    }
    if (text === null) return ""; // Compaction does not send a prompt.
    // The current user block was just appended. Send cards since the previous message once.
    const blocks = value.session.blocks;
    const handbacks = [];
    for (let index = blocks.length - 2; index >= 0; index--) {
      const block = blocks[index];
      if (block.role === "user" && !block.draft && !block.internal && !block.compaction) break;
      if (block.handback) {
        const worker = this.engine.session(block.handback.workerId);
        if (worker && !worker.movedTo && worker.session.startedBy === id && this.canHandBack(value, worker)) {
          handbacks.unshift(block.handback);
        }
      }
    }
    if (handbacks.length) {
      text += `\n\n<handbacks>\n${JSON.stringify(handbacks).replace(/[<>]/g, " ")}\n</handbacks>`;
    }
    return this.orchestrator.prompt(id, text);
  }

  childEnv(id: string): NodeJS.ProcessEnv {
    const value = this.engine.session(id);
    if (!value) {
      return {}; // Catalog and title helpers receive no session credential.
    }
    const task = value.session.orchestrationLeadId && this.orchestrator.run(value.session.orchestrationLeadId)?.tasks.find((task) => task.sessionId === id);
    return {
      ...this.grants.env(id, this.endpoint, !value.session.orchestrationLeadId && !!this.orchestrator.run(id)),
      ...(task && task.scratchDir ? { TMPDIR: task.scratchDir, TMP: task.scratchDir, TEMP: task.scratchDir } : {}),
    };
  }

  async handle(call: ControlCall, signal?: AbortSignal): Promise<unknown> {
    await this.ready;
    signal?.throwIfAborted();
    if (this.stopping) {
      throw new Error("Host is stopping");
    }
    return call.namespace === "control"
      ? this.orchestrator.handle(call.sessionId, call.requestId, call.action, call.input, signal)
      : handleEngineApp(this.engine, this.policy, call.sessionId, call.action, call.input, call.requestId);
  }

  observe(id: string, event: HarnessEvent): void {
    if (!this.stopping) {
      this.orchestrator.observe(id, event);
      this.orchestrator.sync();
    }
  }

  settled(id: string, outcome: ControlOutcome): void {
    const done = this.completions.get(id);
    this.completions.delete(id);
    if (!this.stopping) {
      if (!done && outcome.status !== "completed" && this.orchestrator.run(id)?.status === "active") {
        this.pauseLead(id, outcome.error ?? "The lead turn was stopped. Send a new turn to resume its retained workers.");
      }
      done?.(outcome);
      this.orchestrator.sync();
    }
  }

  pauseLead(id: string, reason: string): void {
    if (this.stopping || this.orchestrator.run(id)?.status !== "active") {
      return;
    }
    const transition = this.orchestrator.pauseRun(id, reason);
    this.transitions.add(transition);
    void transition.catch((error) => console.error("Could not pause background orchestration:", error))
      .finally(() => this.transitions.delete(transition));
  }

  async close(): Promise<void> {
    await this.ready;
    await Promise.allSettled(this.transitions);
    await this.orchestrator.drain();
    this.completions.clear();
    this.grants.clear();
  }
}

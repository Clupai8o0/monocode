import { createHash } from "node:crypto";
import { realpath } from "node:fs/promises";
import { handleAgentApp, type AgentAppHost } from "../src/features/agent-app/model/agentApp";
import { EMPTY_OPERATOR_POLICY, operatorProject, operatorReach, pathKey, withCanonicalPaths } from "../src/features/agent-app/model/operatorPolicy";
import { CLIENT_HARNESSES, clientHarnessNames } from "../src/features/orchestration/model/modelRoles";
import type { Session } from "../src/features/sessions/model/session";
import type { HostEngine } from "./engine";
import { HostOperatorPolicy, operatorSessionProject } from "./operator-policy";
import { hostWorktrees } from "./git-worktrees";
import { listAccounts, accountEnv } from "./accounts";

const ACTIONS = new Set([
  "models.list", "sessions.list", "sessions.read", "sessions.send", "sessions.draft",
  "sessions.start", "sessions.stop", "sessions.archive", "runs.report",
  "prs.watch", "prs.unwatch",
]);
const unavailable = (action: string): never => {
  throw new Error(`${action} is not available in background sessions yet`);
};
const boundedId = (id: string) => createHash("sha256").update(id).digest("hex");
// A path that cannot be resolved is compared as written, like the window does.
const canonical = (path: string) => realpath(path).catch(() => path);

export async function handleEngineApp(
  engine: HostEngine,
  policyFile: HostOperatorPolicy,
  sourceId: string,
  action: string,
  input: Record<string, unknown>,
  requestId: string,
): Promise<unknown> {
  if (!ACTIONS.has(action)) {
    return unavailable(action);
  }
  const sourceValue = engine.session(sourceId);
  if (!sourceValue) {
    throw new Error("Session was not found");
  }
  let policy = EMPTY_OPERATOR_POLICY;
  let policyError: unknown;
  try {
    // Rules and client folders also apply at their real (symlink-resolved) location.
    policy = await withCanonicalPaths(policyFile.read(), canonical);
  } catch (error) {
    policyError = error;
  }
  const projectFor = (value: typeof sourceValue) => {
    const own = operatorSessionProject(engine.store, value, policy);
    // Without a readable policy, distinct checkouts cannot inherit one another's access.
    return policyError && pathKey(value.session.cwd) !== pathKey(own.cwd)
      ? { ...own, cwd: value.session.cwd } : own;
  };
  const project = projectFor(sourceValue);
  // Operator uses project identity while providers run in concrete checkouts.
  const session = (id: string): Session | null => {
    const value = engine.session(id);
    if (!value || value.movedTo) {
      return null;
    }
    return {
      ...value.session, cwd: projectFor(value).cwd,
      ...(value.session.cwd !== engine.store.project(value.projectId).cwd ? { worktreeCwd: value.session.cwd } : {}),
    };
  };
  let clientOnlyReason: string | undefined;
  if (policyError) {
    // Check the same ID the dispatcher will use after validating the input.
    const target = typeof input.sessionId === "string" ? engine.session(input.sessionId.trim()) : undefined;
    const named = input.project;
    if ((target && pathKey(projectFor(target).cwd) !== pathKey(project.cwd)) ||
      (named !== undefined && named !== project.name && pathKey(String(named)) !== pathKey(project.cwd))) {
      throw policyError;
    }
    const reason = policyError instanceof Error ? policyError.message : String(policyError);
    clientOnlyReason = `${reason}. Only ${clientHarnessNames("or")} can work while the policy is unavailable.`;
  }
  function requireAllowedHarness(harness: unknown)
  {
    if (clientOnlyReason && !CLIENT_HARNESSES.some((id) => id === harness)) {
      throw new Error(clientOnlyReason);
    }
  }
  let selectedAccount: string | undefined;
  let startedId: string | undefined;
  let appInput = input;
  // Slot 8b: a builder role with no harness or model is picked from the
  // role table inside startLaunch; its harness is not known here yet.
  const rolePicked = action === "sessions.start" &&
    input.harness === undefined && input.model === undefined &&
    typeof input.role === "string" && !["lead", "worker"].includes(input.role);
  if (action === "sessions.start" && !rolePicked) {
    const harness = input.harness ?? sourceValue.session.harness;
    requireAllowedHarness(harness);
    if (!engine.control.choices().some((choice) => choice.harness === harness)) {
      throw new Error(`${String(harness)} is not available on this host`);
    }
    if (input.account !== undefined && typeof input.account !== "string") {
      throw new Error("account must be a string");
    }
    selectedAccount = input.account as string | undefined ??
      (harness === sourceValue.session.harness ? sourceValue.accountId : undefined);
    accountEnv(engine.store.directory, String(harness), selectedAccount);
    // Browser account preferences are deliberately not used by the host process.
    appInput = { ...input, ...(harness === "claude" || harness === "codex" ? { account: "default" } : {}) };
  }
  if (rolePicked) {
    if (input.account !== undefined && typeof input.account !== "string") {
      throw new Error("account must be a string");
    }
    // The role picks the harness later; its account is resolved in start(), not by the browser resolver.
    const { account: _account, ...rest } = input;
    appInput = rest;
  }
  let usage: ReturnType<typeof engine.control.modelUsage> | undefined;
  const modelUsage = (cwd: string) => usage ??= engine.control.modelUsage(cwd, policy, {
    inherited: { [sourceValue.session.harness]: sourceValue.accountId },
    pinned: rolePicked ? input.account as string | undefined : undefined,
  });
  const host: AgentAppHost = {
    isMono: () => false,
    reportRun: (id, op) => engine.reportRun(id, op),
    policy: async () => policy,
    clientOnlyReason,
    modelUsage,
    modelCatalog() {
      const accounts = listAccounts(engine.store.directory);
      return engine.control.choices().map((choice) => ({
        id: choice.harness, available: true, models: choice.models,
        accounts: [{ id: "default", label: "Default account", isDefault: true }, ...accounts
          .filter((account) => account.provider === choice.harness)
          .map(({ id, label }) => ({ id, label, isDefault: false }))],
      }));
    },
    canonical,
    projects: async () => policyError ? [project.cwd] : engine.store.projects().map((entry) => entry.cwd),
    async session(id)
    {
      const target = session(id);
      // Refuse before the dispatcher can log the prompt as a failed send.
      if (target && (action === "sessions.send" || action === "sessions.draft")) {
        requireAllowedHarness(target.harness);
      }
      return target;
    },
    sessions: async (cwd) => {
      const rows = engine.sessions().filter(value =>
        !value.movedTo && pathKey(projectFor(value).cwd) === pathKey(cwd));
      const working = new Set<string>();
      for (const { session, status, archived } of rows) {
        if (archived || (status !== "running" && !engine.hasBackgroundWork(session.id))) continue;
        working.add(session.id);
        if (session.orchestrationLeadId) working.add(session.orchestrationLeadId);
      }
      const own = pathKey(cwd) === pathKey(project.cwd);
      return rows.filter(({ session }) => own || (!session.orchestrationLeadId && !session.inboxAsk))
        .map(({ session, status, archived }) => ({
          id: session.id, title: session.title, harness: session.harness, model: session.model,
          busy: status === "running", working: working.has(session.id),
          archived: !!archived, hasDraft: session.blocks.some((block) => block.draft),
        }));
    },
    async send(id, text, commandId) {
      const before = engine.session(id)!.revision;
      const receipt = engine.command({ type: "send", commandId: boundedId(commandId), sessionId: id, text }, { agent: true });
      return { alreadySubmitted: receipt.revision <= before };
    },
    async draft(id, text, commandId) {
      const before = engine.session(id)!.revision;
      const receipt = engine.command({ type: "draft", commandId: boundedId(commandId), sessionId: id, text });
      return { alreadySaved: receipt.revision <= before, draft: true };
    },
    async start(launch, id, placement) {
      if (placement) {
        throw new Error("Session placement is not available in background sessions yet");
      }
      if (launch.workspaceMode === "worktree") {
        return unavailable("worktrees.create");
      }
      let target = engine.store.projects().find((entry) => pathKey(entry.cwd) === pathKey(launch.cwd));
      if (!target && pathKey(launch.cwd) === pathKey(project.cwd)) {
        target = engine.store.project(sourceValue.projectId);
      }
      if (!target) {
        throw new Error("Project is not registered on this machine");
      }
      const selected = launch.worktreeCwd ?? target.cwd;
      const boundary = engine.store.projects().find((entry) => pathKey(entry.cwd) === pathKey(selected));
      const selectedPolicy = operatorProject(policy, selected);
      if (policyError && pathKey(selected) !== pathKey(project.cwd)) {
        throw policyError;
      }
      if ((pathKey(project.cwd) !== pathKey(engine.store.project(sourceValue.projectId).cwd) && pathKey(selected) !== pathKey(project.cwd)) ||
        (boundary && boundary.id !== target.id) || !selectedPolicy.operator ||
        (selectedPolicy.client && !operatorProject(policy, target.cwd).client)) {
        if (policyError) {
          throw policyError;
        }
        const denial = operatorReach(policy, project.cwd, selected);
        if (denial) {
          throw new Error(denial.message);
        }
      }
      target = boundary ?? target;
      if (rolePicked) {
        const asked = input.account as string | undefined;
        if (asked !== undefined && asked !== "default" &&
          !listAccounts(engine.store.directory).some((account) => account.id === asked && account.provider === launch.harness)) {
          throw new Error(`account ${asked} does not belong to ${launch.harness}; run models.list for its accounts`);
        }
        const inherited = launch.harness === sourceValue.session.harness ? sourceValue.accountId : undefined;
        selectedAccount = asked ?? modelUsage(launch.cwd).accountFor(launch.harness, inherited);
        accountEnv(engine.store.directory, launch.harness, selectedAccount);
      }
      startedId = `app-${boundedId(id)}`;
      engine.command({
        type: "create", commandId: `create-${boundedId(id)}`, projectId: target.id,
        harness: launch.harness, model: launch.model, modelSettings: launch.modelSettings,
        runtimeMode: launch.runtimeMode, accountId: selectedAccount, worktreeCwd: launch.worktreeCwd,
      }, { sessionId: startedId, sessionPatch: launch.sessionPatch });
      engine.command({ type: launch.draft ? "draft" : "send", commandId: `send-${boundedId(id)}`, sessionId: startedId, text: launch.prompt }, { agent: true });
    },
    stop: (id) => engine.stopSession(id),
    async remove(id, mode) {
      if (mode !== "archive") {
        return unavailable("sessions.delete");
      }
      await engine.stopSession(id);
      engine.updateSession(id, { archived: true });
    },
    async worktrees(cwd) {
      const listed = await hostWorktrees(cwd);
      return { ...listed, worktrees: listed.worktrees.map((tree) => ({
        ...tree, locked: false, prunable: false, dirty: false, unpushed: 0, sessionIds: [],
      })) };
    },
    createWorktree: async () => unavailable("worktrees.create"),
    notes: async () => unavailable("notes.list"),
    note: async () => unavailable("notes.read"),
    saveNote: async () => unavailable("notes.write"),
    agentFiles: async () => unavailable("memory.read"),
    readAgentFile: async () => unavailable("memory.read"),
    writeAgentFile: async () => unavailable("memory.add"),
  };
  const result = await handleAgentApp(session(sourceId)!, requestId, action, appInput, host);
  if (action === "sessions.start" && result && typeof result === "object") {
    return { ...result, id: startedId, account: selectedAccount ?? "default" };
  }
  return result;
}

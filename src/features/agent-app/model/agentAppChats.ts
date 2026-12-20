import { pathKey, projectName } from "../../../shared/lib/paths";
import { isPastMonoChat } from "../../monos/model/monoPastChats";
import { starterMonoId } from "../../monos/starters/starterMono";
import { WORKFLOW_COACH_MONO } from "../../monos/starters/workflowCoachMono";
import { isLocalProject } from "../../projects/model/recents";
import type { Session } from "../../sessions/model/session";
import type { AgentAppHost } from "./agentApp";
import { configurationText as text } from "./agentAppMonos";
import { operatorProject, operatorWorkspaceClient } from "./operatorPolicy";
import { sessionConversationPage } from "./sessionConversation";

export type ChatSummary = Pick<Session, "id" | "cwd" | "title" | "harness"> & {
  worktreeCwd?: string | null;
  updatedAt: number;
  userMessages: number;
  opening: string;
  failures: number;
};

export function isChatAction(action: string) {
  return action === "chats.recent" || action === "chats.read";
}

export function isWorkflowCoach(source: Session, host: AgentAppHost) {
  const id = host.monoOf?.(source.id)?.id;
  return !!id && id === starterMonoId(WORKFLOW_COACH_MONO);
}

/** Never reached from another project: these chats can hold any project's work. */
export function hiddenAcrossProjects(
  session: { id: string; inboxAsk?: unknown; orchestrationLeadId?: unknown },
  host: AgentAppHost,
): boolean {
  return !!(
    session.inboxAsk ||
    session.orchestrationLeadId ||
    host.isMono(session.id) ||
    isPastMonoChat(session.id) ||
    host.isHabitRun?.(session.id)
  );
}

// Cache real paths only within this request. A busy project can have hundreds of chats.
async function projectAccess(host: AgentAppHost) {
  const canonical = host.canonical?.bind(host);
  if (!host.policy || !canonical)
    throw new Error("Operator policy is unavailable");
  const policy = await host.policy();
  const paths = new Map<string, Promise<string>>();
  const real = (path: string) => {
    const resolved = paths.get(path) ?? canonical(path);
    paths.set(path, resolved);
    return resolved;
  };
  return async (cwd: string, checkout?: string | null) => {
    if (!isLocalProject(cwd) || (checkout && !isLocalProject(checkout)))
      return "hidden";
    if (operatorWorkspaceClient(policy, cwd, checkout ?? undefined))
      return "client";
    try {
      const [root, tree] = await Promise.all([
        real(cwd),
        checkout ? real(checkout) : undefined,
      ]);
      if (operatorWorkspaceClient(policy, root, tree)) return "client";
      return [cwd, checkout, root, tree].every(
        (path) =>
          !path ||
          (isLocalProject(path) && operatorProject(policy, path).operator),
      )
        ? "allowed"
        : "hidden";
    } catch {
      return "hidden";
    }
  };
}

export async function visibleLocalProjects(
  host: AgentAppHost,
  projects: string[],
) {
  const access = await projectAccess(host);
  const unique = [
    ...new Map(projects.map((path) => [pathKey(path), path])).values(),
  ];
  const visible = await Promise.all(unique.map((path) => access(path)));
  return unique.filter((_, index) => visible[index] === "allowed");
}

export async function coachSuggestionProject(
  host: AgentAppHost,
  project: string,
  checkout?: string,
) {
  // Hidden projects drop out first, so a name shared with one says nothing.
  const known = await visibleLocalProjects(host, (await host.projects?.()) ?? []);
  const names = known.filter((path) => projectName(path) === project);
  const path =
    known.find((path) => pathKey(path) === pathKey(project)) ??
    (names.length === 1 ? names[0] : undefined);
  const access = await projectAccess(host);
  if (!path || (await access(path, checkout)) !== "allowed") {
    throw new Error("Project was not found");
  }
  return path;
}

function count(value: unknown, name: string, fallback: number, max: number) {
  if (value === undefined) return fallback;
  if (
    typeof value !== "number" ||
    !Number.isInteger(value) ||
    value < 1 ||
    value > max
  ) {
    throw new Error(`${name} must be an integer from 1 to ${max}`);
  }
  return value;
}

export async function handleAgentAppChats(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
) {
  if (!isWorkflowCoach(source, host)) {
    throw new Error(`${action} is only for the Workflow Coach`);
  }
  const access = await projectAccess(host);
  if (!host.chatSummaries) throw new Error("Chat history is unavailable");
  if (action === "chats.read") {
    const id = text(input.sessionId, "sessionId", 256);
    if (input.only !== undefined && input.only !== "user")
      throw new Error("only must be user");
    const missing = new Error("Session was not found");
    const [row] = await host.chatSummaries(0, id);
    if (
      !row ||
      row.id !== id ||
      hiddenAcrossProjects(row, host) ||
      (await access(row.cwd, row.worktreeCwd)) !== "allowed"
    )
      throw missing;
    const target = await (host.chatSession?.(id) ?? host.session(id));
    if (
      !target ||
      target.id !== id ||
      target.monoTranscript ||
      target.ephemeral ||
      // It moved project since the check above.
      target.cwd !== row.cwd ||
      (target.worktreeCwd ?? null) !== (row.worktreeCwd ?? null) ||
      hiddenAcrossProjects(target, host) ||
      (await access(target.cwd, target.worktreeCwd)) !== "allowed"
    )
      throw missing;
    return sessionConversationPage(target, {
      before:
        input.before === undefined
          ? undefined
          : text(input.before, "before", 256),
      limit: input.limit as number | undefined,
      maxChars: input.maxChars as number | undefined,
      userOnly: input.only === "user",
    });
  }

  const days = count(input.days, "days", 7, 31);
  const limit = count(input.limit, "limit", 100, 200);
  const project =
    input.project === undefined
      ? undefined
      : text(input.project, "project", 4096);
  const since = (host.now?.() ?? new Date()).getTime() - days * 86_400_000;
  const rows = (await host.chatSummaries(since)).filter(
    (row) => row.updatedAt >= since && !hiddenAcrossProjects(row, host),
  );
  const visibility = await Promise.all(
    rows.map((row) => access(row.cwd, row.worktreeCwd)),
  );
  // A filter must not confirm a guessed client name or path.
  const hiddenClientChats = visibility.filter(
    (result) => result === "client",
  ).length;
  const chats = rows
    .filter(
      (row, index) =>
        visibility[index] === "allowed" &&
        (!project ||
          pathKey(project) === pathKey(row.cwd) ||
          projectName(row.cwd) === project),
    )
    .slice(0, limit)
    .map((row) => ({
      sessionId: row.id,
      project: projectName(row.cwd),
      path: row.cwd,
      title: row.title,
      harness: row.harness,
      updatedAt: row.updatedAt,
      userMessages: row.userMessages,
      failures: row.failures,
      opening: row.opening,
    }));
  return { since, chats, hiddenClientChats };
}

import { projectKey, projectName } from "../../../shared/lib/paths";
import type {
  HostCommand, HostProject, HostSession, HostSessionSummary,
} from "../../connections/model/protocol";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { sessionNeedsInput, type Session } from "../../sessions/model/session";
import { BUSY_PHASES, type RuntimeCommand, type RuntimePhase } from "../../sessions/runtime/runtimeTypes";
import { portablePath } from "../../sync/model/projectKeys";
import { pendingApproval, RECENT_BLOCKS } from "./limits";

export type HubChat = {
  row: SessionSummary;
  session?: Session;
  runtime?: { revision: number; phase: RuntimePhase; turn?: { seq: number } };
};

export type HubEntry = {
  summary: HostSessionSummary;
  contentKey: string;
  content?: HostSession;
};

export function shareable(chat: Pick<Session, "cwd" | "worktreeCwd">) {
  return portablePath(chat.cwd) && (!chat.worktreeCwd || portablePath(chat.worktreeCwd));
}

export function pickSessions(chats: HubChat[], now: number): HubChat[] {
  const cutoff = now - 14 * 86_400_000;
  return chats
    .filter(({ row, session }) =>
      !row.archived && row.updatedAt >= cutoff && shareable(row) &&
      (!session || (shareable(session) && !session.ephemeral && !session.inboxAsk)))
    .sort((a, b) => b.row.updatedAt - a.row.updatedAt || a.row.id.localeCompare(b.row.id))
    .slice(0, 200);
}

function contentKey({ row, runtime }: HubChat): string {
  return `${row.updatedAt}:${runtime?.revision ?? 0}`;
}

export function needsContent(chat: HubChat, sent: ReadonlyMap<string, string>, need: ReadonlySet<string>) {
  return sent.get(chat.row.id) !== contentKey(chat) || need.has(chat.row.id);
}

export function buildEntry(chat: HubChat, includeContent: boolean): HubEntry {
  const { row, session, runtime } = chat;
  const source = session ?? row;
  const running = runtime ? BUSY_PHASES.has(runtime.phase) : !!session?.busy;
  const meta: Omit<HostSession, "session"> = {
    projectId: encodeURIComponent(projectKey(source.cwd)),
    revision: row.updatedAt,
    status: running ? "running" : runtime?.phase === "interrupted" ? "interrupted" : "idle",
    runId: running && runtime?.turn ? `turn-${runtime.turn.seq}` : undefined,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    pinned: row.pinned,
    archived: row.archived,
  };
  const summary: HostSessionSummary = {
    ...meta,
    id: row.id,
    title: source.title,
    cwd: source.cwd,
    harness: source.harness,
    model: source.model,
    runtimeMode: source.runtimeMode,
    providerSessionId: source.providerSessionId ?? null,
    branch: source.branch,
    worktreeCwd: source.worktreeCwd,
    linkedWorkItem: source.linkedWorkItem,
    needsInput: session ? sessionNeedsInput(session) : false,
    draft: row.draft,
  };
  const entry: HubEntry = { summary, contentKey: contentKey(chat) };
  if (includeContent && session) {
    const start = Math.max(0, session.blocks.length - RECENT_BLOCKS);
    const blocks = session.blocks.filter((block, index) => index >= start || pendingApproval(block));
    entry.content = { ...meta, session: { ...session, blocks } };
  }
  return entry;
}

export function projectsFor(entries: HubEntry[]): HostProject[] {
  const projects = new Map<string, HostProject>();
  for (const { summary: { projectId: id, cwd } } of entries) {
    if (cwd && !projects.has(id)) {
      projects.set(id, { id, cwd, name: projectName(cwd) });
    }
  }
  return [...projects.values()];
}

export function phoneCommand(command: HostCommand): RuntimeCommand | undefined {
  switch (command.type) {
    case "approve":
      // Codex converts allow/deny to accept/decline at the provider boundary.
      return { type: "approve", requestId: command.requestId, decision: command.decision };
    case "answer":
      return { type: "answer", requestId: command.requestId, reply: command.reply };
    case "cancel":
      return { type: "stop" };
    case "send":
      // The phone sends text. A host attachment id isn't a file on this Mac.
      if (command.attachments?.length || !command.text.trim()) return undefined;
      return {
        type: "send",
        message: {
          id: `phone-${command.commandId}`, text: command.text,
          attachments: [], intent: command.intent ?? "default",
        },
      };
    default:
      return undefined;
  }
}

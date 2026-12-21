import { composeToolTitle } from "../../../integrations/harness/core/preview";
import { liveModelRuns, modelRunLabel, sessionWorking } from "./modelRuns";
import { displayPath } from "../../../shared/lib/paths";
import {
  sessionDisplayTitle,
  sessionNeedsInput,
  type Block,
  type HarnessId,
  type Session,
} from "./session";

export type LiveAgent = {
  id: string;
  cwd: string;
  title: string;
  harness: HarnessId;
  activity: string;
  startedAt?: number;
  durationMs?: number;
  needsApproval: boolean;
  done: boolean;
};

/** Inbox discussions and orchestration workers have their own panels, so
 * they are never tracked as finished-but-unseen chats. */
export function isLiveAgentSession(
  session: Pick<Session, "inboxAsk" | "orchestrationLeadId">,
): boolean {
  return !session.inboxAsk && !session.orchestrationLeadId;
}

export function liveAgentsFromSessions(
  sessions: Session[],
  unseenFinishedIds: ReadonlySet<string> = new Set(),
  excludedIds: ReadonlySet<string> = new Set(),
  now: number = Date.now(),
): LiveAgent[] {
  const agents: LiveAgent[] = [];
  for (const session of sessions) {
    if (excludedIds.has(session.id) || !isLiveAgentSession(session)) continue;
    const live = !session.worktreeRemoved &&
      (sessionWorking(session, now) || sessionNeedsInput(session));
    if (live || unseenFinishedIds.has(session.id)) {
      agents.push(toLiveAgent(session, !live, now));
    }
  }
  return agents.sort(compareLiveAgents);
}

export function formatLiveElapsed(startedAt: number, now: number): string {
  const seconds = Math.max(1, Math.round((now - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (minutes < 60) return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  const minRest = minutes % 60;
  return minRest ? `${hours}h ${minRest}m` : `${hours}h`;
}

function backgroundActivity(session: Session, now: number) {
  const runs = liveModelRuns(session.modelRuns, now);
  const jobs = session.jobs ?? [];
  return {
    activity: runs.length
      ? `Waiting on ${modelRunLabel(runs[0].route)}`
      : jobs.find((job) => job.description.trim())?.description || "Background work",
    startedAt: Math.min(...runs.map((run) => run.startedAt), ...jobs.map((job) => job.startedAt)),
  };
}

function toLiveAgent(session: Session, done: boolean, now: number): LiveAgent {
  const pending = session.blocks.find(
    (block) => block.approval && !block.approval.decided,
  );
  const pendingQuestion = session.pendingQuestion;
  const background = !done && !session.busy && !pending && !pendingQuestion
    ? backgroundActivity(session, now)
    : undefined;
  return {
    id: session.id,
    cwd: session.cwd,
    title: sessionDisplayTitle(session.title, session.harness),
    harness: session.harness,
    activity: done
      ? "Done"
      : pendingQuestion
        ? pendingQuestion.title ||
          pendingQuestion.questions[0]?.prompt ||
          "Question"
        : background?.activity ?? activityLabel(pending ?? lastActivityBlock(session.blocks), session.cwd),
    startedAt: background?.startedAt ?? turnStartedAt(session.blocks),
    durationMs: done ? turnDurationMs(session.blocks) : undefined,
    needsApproval: Boolean(pending) || Boolean(pendingQuestion),
    done,
  };
}

function compareLiveAgents(a: LiveAgent, b: LiveAgent): number {
  if (a.needsApproval !== b.needsApproval) return a.needsApproval ? -1 : 1;
  if (a.done !== b.done) return a.done ? 1 : -1;
  return (
    (a.startedAt ?? Number.MAX_SAFE_INTEGER) -
    (b.startedAt ?? Number.MAX_SAFE_INTEGER)
  );
}

function lastActivityBlock(blocks: Block[]): Block | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.role === "user") break;
    if (block.role === "tool" || block.role === "approval") return block;
    if (block.role === "handoff" && block.handoff?.status === "preparing") {
      return block;
    }
  }
  return undefined;
}

function turnStartedAt(blocks: Block[]): number | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "user") return blocks[i].startedAt;
  }
  return undefined;
}

function turnDurationMs(blocks: Block[]): number | undefined {
  for (let i = blocks.length - 1; i >= 0; i--) {
    if (blocks[i].role === "user") return blocks[i].durationMs;
  }
  return undefined;
}

function activityLabel(block: Block | undefined, cwd: string): string {
  if (!block) return "Working";
  if (block.role === "handoff" && block.handoff?.status === "preparing") {
    return "Preparing a handoff";
  }
  const preview = block.tool?.preview;
  const path = preview?.path
    ? displayPath(preview.path, cwd)
    : preview?.fileName;
  return (
    composeToolTitle({
      kind: block.tool?.kind,
      title: block.text || block.tool?.title,
      path,
      query: preview?.query,
      previewKind: preview?.kind,
      cwd,
    }) || "Working"
  );
}

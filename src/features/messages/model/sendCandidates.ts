/**
 * Send to all: this window's open chats as candidates, and the submit that
 * `sessions.send` uses, with the same refusals. App lends the parts it owns.
 */
import type { Session } from "../../sessions/model/session";
import { sessionDraftBlock } from "../../sessions/model/session";
import { getComposerDraft } from "../../sessions/model/draftCache";
import { needsItemsNow } from "../../needsYou/model/projectNeeds";
import type { SendCandidate } from "./sendToAll";
import { recordMessage } from "./messageLog";

export type SendCandidateFacts = {
  isMono(id: string): boolean;
  /** A lead running an orchestration, or a session that only lives inside one. */
  isOrchestration(session: Session): boolean;
};

/** Approvals and questions: the session is waiting on the user, not on a message. */
function waitingOnUser(): ReadonlySet<string>
{
  const ids = new Set<string>();
  for (const item of needsItemsNow()) {
    if (item.key.includes("|approval|") || item.key.includes("|question|")) {
      ids.add(item.sessionId);
    }
  }
  return ids;
}

export function sendCandidatesFrom(
  sessions: readonly Session[],
  facts: SendCandidateFacts,
): SendCandidate[]
{
  const waiting = waitingOnUser();
  return sessions.map((session) => ({
    id: session.id,
    title: session.title,
    cwd: session.cwd,
    checkout: session.worktreeCwd,
    busy: !!session.busy,
    hidden: !!(
      session.sidebarHidden ||
      session.ephemeral ||
      session.inboxAsk ||
      session.worktreeRemoved
    ),
    mono: facts.isMono(session.id),
    orchestration: facts.isOrchestration(session),
    needsInput: waiting.has(session.id) || !!session.pendingQuestion,
    draft: !!sessionDraftBlock(session) || !!getComposerDraft(session.id)?.trim(),
    started: session.blocks.some((block) => block.role === "user" && !block.draft),
  }));
}

export type SendSubmitDeps = {
  session(id: string): Session | undefined;
  submit(id: string, text: string, requestId: string): boolean | Promise<boolean>;
  /** Monos and orchestration sessions never get a broadcast, even if they became one meanwhile. */
  facts?: SendCandidateFacts;
  /** The project wall, on real paths, from the sending project: a reason when this chat is out of reach. */
  blocked?(session: Session, from?: string): Promise<string | undefined>;
};

/**
 * One send, refused the way `sessions.send` refuses: busy, holding a draft, or
 * already sent with this request id (then it counts as sent, never twice).
 */
export async function submitToSession(
  deps: SendSubmitDeps,
  id: string,
  text: string,
  requestId: string,
  from?: string,
): Promise<boolean>
{
  const first = readyTarget(deps, id, requestId);
  if (first === "sent") {
    return true;
  }
  const blocked = await deps.blocked?.(first, from);
  if (blocked) {
    throw new Error(blocked);
  }
  // The wall check is async: the chat may have changed meanwhile, so check again.
  const now = readyTarget(deps, id, requestId);
  if (now === "sent") {
    return true;
  }
  if (now.cwd !== first.cwd || now.worktreeCwd !== first.worktreeCwd) {
    throw new Error("It moved to another project");
  }
  return deps.submit(id, text, requestId);
}

function readyTarget(deps: SendSubmitDeps, id: string, requestId: string): Session | "sent"
{
  const target = deps.session(id);
  if (!target) {
    throw new Error("That chat is no longer open");
  }
  if (target.blocks.some((block) => block.appRequestId === requestId)) {
    return "sent";
  }
  if (target.busy) {
    throw new Error("Busy; try again when it finishes");
  }
  if (target.pendingQuestion || waitingOnUser().has(id)) {
    throw new Error("It is waiting on you");
  }
  if (sessionDraftBlock(target) || getComposerDraft(id)?.trim()) {
    throw new Error("It has an unsent draft");
  }
  if (deps.facts?.isMono(id) || deps.facts?.isOrchestration(target)) {
    throw new Error("It is a Mono or part of an orchestration");
  }
  return target;
}

/** What the Messages chip needs for Send to all, built from App's own parts. */
export function sendToAllAdapter(
  sessions: () => readonly Session[],
  facts: SendCandidateFacts,
  submit: (id: string, text: string, requestId: string) => boolean | Promise<boolean>,
  blocked?: (session: Session, from?: string) => Promise<string | undefined>,
): {
  candidates(): SendCandidate[];
  submit(id: string, text: string, requestId: string, from?: string): Promise<boolean>;
}
{
  const deps: SendSubmitDeps = {
    session: (id) => sessions().find((session) => session.id === id),
    submit,
    facts,
    blocked,
  };
  return {
    candidates: () => sendCandidatesFrom(sessions(), facts),
    submit: (id, text, requestId, from) => submitToSession(deps, id, text, requestId, from),
  };
}

/** A handback that reached its lead, in the Messages log. Never throws. */
export function recordHandbackMessage(
  meta: { workerId: string; title?: string; changed?: string },
  workerCwd: string,
  lead: Pick<Session, "id" | "title" | "cwd">,
): void
{
  try {
    recordMessage({
      kind: "handback",
      from: { sessionId: meta.workerId, name: meta.title, cwd: workerCwd },
      to: { sessionId: lead.id, name: lead.title, cwd: lead.cwd },
      text: meta.changed || meta.title || "Handback",
    });
  } catch {
    // The log is a convenience; a handback never fails because of it.
  }
}

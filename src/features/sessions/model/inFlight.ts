import { leafIds, newTab, type WorkspaceTab } from "../../workspace/model/layout";
import type { DockSide, ProjectTerminalDock } from "../../projects/model/projectTerminal";
import { liveModelRuns, modelRunLabel, sessionWorking } from "./modelRuns";
import { sessionNeedsInput, type Session } from "./session";
import { stopStreaming } from "../../../integrations/harness/core/apply";
import type { ProjectReturnMemory } from "../../projects/model/projectReturn";

export const INTERRUPT_MESSAGE =
  "Turn interrupted when MonoCode quit.";

/** Opens the note on a chat whose reply was done but whose background work
 * (shells, agents, outside models) died with the app. */
export const BACKGROUND_STOPPED =
  "Background work stopped when MonoCode quit";

export const CONTINUE_PROMPT = "Continue from where you left off.";

/** Shown when the app stopped mid-turn without a normal quit (crash, kill).
 * Unlike `INTERRUPT_MESSAGE` it does not auto-continue: the user decides. */
export const APP_QUIT_CUT_OFF = "Interrupted when the app quit.";

export type InFlightRef = {
  sessionId: string;
  cwd: string;
};

export type ResumedWorkspace = {
  sessions: Session[];
  tabs: WorkspaceTab[];
  activeTabId: string;
  projectCwd: string;
  projectTerminals?: ProjectTerminalDock[];
  projectReturnMemory?: ProjectReturnMemory;
  lastDockSide?: DockSide;
};

/** A turn, approval or background job that would be lost if this webview died. */
export function isInFlightSession(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    (sessionWorking(session, Date.now()) || sessionNeedsInput(session))
  );
}

export function hasInFlightSessions(sessions: Session[]): boolean {
  return sessions.some(isInFlightSession);
}

/**
 * Busy chats in tab order, then parked ones still running after their tab closed.
 * Only persistable sessions can come back after a real quit.
 */
export function inFlightRefs(
  sessions: Session[],
  tabs: WorkspaceTab[],
): InFlightRef[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const seen = new Set<string>();
  const refs: InFlightRef[] = [];

  const push = (session: Session | undefined) => {
    if (!session || session.inboxAsk || seen.has(session.id)) return;
    if (!isInFlightSession(session) || !canResumeAfterQuit(session)) return;
    seen.add(session.id);
    refs.push({ sessionId: session.id, cwd: session.cwd });
  };

  for (const tab of tabs) {
    for (const id of leafIds(tab.layout)) push(byId.get(id));
  }
  for (const session of sessions) push(session);
  return refs;
}

export function quitWhileBusyMessage(count: number): string {
  if (count === 1) {
    return "1 chat is still running, counting background work. Quit anyway? Its work stops now, and the chat resumes when you reopen MonoCode.";
  }
  return `${count} chats are still running, counting background work. Quit anyway? Their work stops now, and the chats resume when you reopen MonoCode.`;
}

/**
 * Seal streams/tools and record that a real quit cut the turn short.
 * Idempotent for the current turn only — a later turn after Continue still
 * gets a fresh note. Matching any interrupt in the transcript would skip
 * resume on the second quit.
 */
/**
 * Seal a turn the app lost without a normal quit, and say so once. A turn a
 * normal quit already marked keeps that note (and its auto-continue).
 */
export function markTurnCutOff(session: Session): Session {
  const sealed = { ...sealOpenWork(stopStreaming(session)), busy: false };
  const last = sealed.blocks[sealed.blocks.length - 1];
  if (last?.role === "system" && last.notice === "interrupt") return sealed;
  return {
    ...sealed,
    blocks: [
      ...sealed.blocks,
      {
        id: crypto.randomUUID(),
        role: "system",
        text: APP_QUIT_CUT_OFF,
        notice: "interrupt",
      },
    ],
  };
}

export function markTurnInterrupted(session: Session): Session {
  const text = interruptNote(session);
  const sealed = { ...sealOpenWork(stopStreaming(session)), busy: false };
  if (lastBlockIsInterrupt(sealed)) return sealed;
  return {
    ...sealed,
    blocks: [
      ...sealed.blocks,
      {
        id: crypto.randomUUID(),
        role: "system",
        text,
        notice: "interrupt",
      },
    ],
  };
}

/** Fixed text: job names come from the agent, so they stay in the note. */
export const BACKGROUND_CONTINUE_PROMPT =
  "MonoCode quit and stopped this chat's background work. Check what it finished, then start again only what is still needed.";

const NAMED_JOBS = 4;

/** The app's own note, never a provider's status that happens to read alike. */
function isBackgroundNote(block: Session["blocks"][number] | undefined) {
  return (
    block?.role === "system" &&
    block.notice === "interrupt" &&
    block.text.startsWith(BACKGROUND_STOPPED)
  );
}

/** The last message's turn was timed, which only happens when it ends. */
function replyFinished(session: Session): boolean {
  for (let i = session.blocks.length - 1; i >= 0; i--) {
    const block = session.blocks[i];
    // A message sent mid-turn joined it; only the one that opened it is timed.
    if (block.role === "user" && block.sentAt == null) {
      return block.durationMs != null;
    }
  }
  return false;
}

/** A cut-off reply, or the background work an idle chat was waiting on. */
function interruptNote(session: Session): string {
  if (session.busy || sessionNeedsInput(session)) return INTERRUPT_MESSAGE;
  // An outside model usually runs inside one of the jobs: name it once.
  const names = session.jobs?.length
    ? session.jobs.map((job) => job.description)
    : liveModelRuns(session.modelRuns, Date.now()).map((run) =>
        modelRunLabel(run.route),
      );
  if (names.length === 0) {
    // Read back after a crash: jobs are not stored, but a finished reply is.
    return replyFinished(session) ? `${BACKGROUND_STOPPED}.` : INTERRUPT_MESSAGE;
  }
  const more = names.length - NAMED_JOBS;
  return `${BACKGROUND_STOPPED}: ${names.slice(0, NAMED_JOBS).join("; ")}${
    more > 0 ? `; and ${more} more` : ""
  }.`;
}

/** What to send when a chat picks up after a quit. */
export function continuePrompt(session: Session): string {
  const last = session.blocks[session.blocks.length - 1];
  return isBackgroundNote(last) ? BACKGROUND_CONTINUE_PROMPT : CONTINUE_PROMPT;
}

/** The app's own nudge after a quit, not something the user asked for. */
export function isContinuePrompt(text: string): boolean {
  const trimmed = text.trim();
  return trimmed === CONTINUE_PROMPT || trimmed === BACKGROUND_CONTINUE_PROMPT;
}

export function workspaceFromResumed(
  sessions: Session[],
): ResumedWorkspace | null {
  sessions = sessions.filter((session) => !session.inboxAsk);
  if (sessions.length === 0) return null;
  const tabs = sessions.map((session) => newTab(session.id));
  return {
    sessions,
    tabs,
    activeTabId: tabs[0].id,
    projectCwd: sessions[0].cwd,
  };
}

export function wasTurnInterrupted(session: Session): boolean {
  return lastBlockIsInterrupt(session);
}

/**
 * Provider thread exists and the quit note is still the last block.
 * A Continue (or any later user turn) appends after it, so this stays one-shot.
 */
export function canAutoContinue(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    !!session.providerSessionId &&
    !session.busy &&
    lastBlockIsInterrupt(session)
  );
}

/** The chat's last word is the note a normal quit leaves on a cut-off turn. */
export function lastBlockIsInterrupt(session: Session): boolean {
  const last = session.blocks[session.blocks.length - 1];
  return (
    (last?.role === "system" && last.text === INTERRUPT_MESSAGE) ||
    isBackgroundNote(last)
  );
}

export function inFlightSnapshotKey(refs: InFlightRef[]): string {
  return refs.map((ref) => ref.sessionId).join("\n");
}

/**
 * Skip the first idle paint after boot so a restored snapshot is not wiped
 * before the turn is marked busy again. Once this process has seen a live
 * in-flight chat, an empty list is a real "turn finished" and should clear.
 */
export function shouldWriteInFlightSnapshot(
  key: string,
  refs: InFlightRef[],
  previousKey: string | null,
  sawInFlight: boolean,
): boolean {
  if (previousKey === key) return false;
  if (refs.length === 0 && !sawInFlight) return false;
  return true;
}

function canResumeAfterQuit(session: Session): boolean {
  return (
    !session.worktreeRemoved &&
    session.cwd !== "~" &&
    session.blocks.some((block) => block.role === "user")
  );
}

function sealOpenWork(session: Session): Session {
  return {
    ...session,
    busy: false,
    blocks: session.blocks.flatMap((block) => {
      if (block.role === "approval" && !block.approval?.decided) return [];
      if (!shouldCancelTool(block)) return [block];
      const { approval, ...rest } = block;
      return [
        {
          ...rest,
          streaming: false,
          tool: block.tool
            ? { ...block.tool, status: "cancelled" }
            : block.tool,
          ...(approval?.decided ? { approval } : {}),
        },
      ];
    }),
  };
}

function shouldCancelTool(block: Session["blocks"][number]): boolean {
  if (block.approval && !block.approval.decided) return true;
  if (!block.tool) return false;
  if (block.streaming) return true;
  const status = block.tool.status?.toLowerCase() ?? "";
  return (
    status === "in_progress" || status === "pending" || status === "running"
  );
}

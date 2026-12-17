/**
 * Slot 6: hand a chat's work to a fresh session, with no compaction.
 *
 * At a usage limit, or once a thread grows past the context mark, the chat
 * offers "Hand off". A fresh session (new provider thread, often on another
 * account) starts in the same working copy from a short written brief; the old
 * chat says where the work went. Pure: the app glue creates the session.
 */
import { resumeIntentFor } from "./effortAsk";
import { buildDeterministicHandoff } from "./handoff";
import {
  HARNESS_LABEL,
  sessionDraftBlock,
  titleFromPrompt,
  type HandedOffLink,
  type QueuedMessage,
  type Session,
} from "./session";

/** Context level (tokens) at which a long thread offers Hand off. */
export const DEFAULT_CONTEXT_MARK = 150_000;
/** After "Not now", offer again once the context has grown this much more. */
export const HANDOFF_OFFER_AGAIN_TOKENS = 50_000;
/** An agent-written recap shorter than this is ignored (use the app's own). */
export const MIN_AGENT_RECAP = 40;

const CONTEXT_MARK_KEY = "monocode.handoff.contextMark";

/** The context mark in use: a positive whole number in localStorage, or the default. */
export function handoffContextMark(): number {
  try {
    const value = Number(localStorage.getItem(CONTEXT_MARK_KEY));
    return Number.isFinite(value) && value > 0
      ? Math.round(value)
      : DEFAULT_CONTEXT_MARK;
  } catch {
    return DEFAULT_CONTEXT_MARK;
  }
}

export type HandoffOffer =
  | { reason: "limit" }
  | { reason: "long"; contextUsed: number }
  /** The user picked another harness's model in the picker. */
  | { reason: "switch"; to: string };

/**
 * Should this chat offer "Hand off" now? Null when not.
 *
 * Never for a chat that already handed off (`handedOffTo`), an `ephemeral` or
 * `inboxAsk` chat, a remote chat (`cwd` starts with "remote://"), or one whose
 * working copy was removed (`worktreeRemoved`). Wait for the runtime to
 * settle too: taking a queue hold projects its current phase back onto busy.
 *
 * - limit: `usageLimit` is set.
 * - long: `context.used >= contextMark`, unless `handoffDismissedAt` is set and
 *   `context.used < handoffDismissedAt + HANDOFF_OFFER_AGAIN_TOKENS`.
 * limit wins over long. A chat with no user block (`role === "user"`, not
 * `draft`) never offers.
 */
export function handoffOffer(
  session: Session,
  contextMark: number = DEFAULT_CONTEXT_MARK,
): HandoffOffer | null {
  if (
    session.handedOffTo ||
    session.ephemeral ||
    session.inboxAsk ||
    session.cwd.startsWith("remote://") ||
    session.worktreeRemoved ||
    session.busy ||
    session.runtimeBusy
  ) {
    return null;
  }
  if (!session.blocks.some((b) => b.role === "user" && !b.draft)) return null;
  if (session.usageLimit) return { reason: "limit" };
  const used = session.context?.used;
  if (used === undefined || used < contextMark) return null;
  const dismissed = session.handoffDismissedAt;
  if (dismissed && used < dismissed + HANDOFF_OFFER_AGAIN_TOKENS) return null;
  return { reason: "long", contextUsed: used };
}

/** Recheck the source after awaiting policy, including explicit switches. */
export function handoffStillValid(initial: Session, current: Session, offer: HandoffOffer): boolean {
  if (current.cwd !== initial.cwd || current.worktreeCwd !== initial.worktreeCwd ||
      current.worktreeRemoved || current.harness !== initial.harness) return false;
  // A switch already busy at entry can be the user's "Start anyway" choice.
  return offer.reason === "switch"
    ? !current.busy || !!initial.busy
    : handoffOffer(current, handoffContextMark())?.reason === offer.reason;
}

/** Preserve the approval step for both plans and orchestration proposals. */
export const freshHandoffIntent = resumeIntentFor;

/** Saving a draft can seed the title from its text or attachment names. */
export function freshHandoffTitle(session: Session): string {
  const draft = sessionDraftBlock(session);
  return draft &&
    session.title === titleFromPrompt(draft.text, session.harness, draft.attachments)
    ? HARNESS_LABEL[session.harness]
    : session.title;
}

/**
 * The fresh session's first message. Shape (sections joined by one blank line):
 *
 *   You are continuing work from another session ("<fromTitle>"), which <why>.
 *   This is a fresh session: the old thread is not loaded. Pick up where it left
 *   off and do not redo finished work.
 *
 *   Working copy: <workCwd> on branch <branch>. Run `git status` and
 *   `git log --oneline -5` first to see what is already done.
 *
 *   <handoff>
 *   <recap>
 *   </handoff>
 *
 * <why>: limit -> "hit its usage limit"; long -> "grew long (<N>K tokens of context)"
 * where N = round(contextUsed / 1000); long without contextUsed -> "grew long".
 * <workCwd> = session.worktreeCwd || session.cwd. The "on branch <branch>" part is
 * left out when `session.branch` is missing ("Working copy: <workCwd>. Run ...").
 * <recap> = `agentRecap` trimmed when it is at least MIN_AGENT_RECAP characters,
 * otherwise `buildDeterministicHandoff(session)` trimmed. When the recap is empty
 * the whole <handoff> section is left out. Queued follow-ups from
 * `carriedFollowUps(session)` are added last as a numbered list.
 */
export function buildFreshHandoffBrief(input: {
  session: Session;
  offer: HandoffOffer;
  /** A recap the old agent wrote, when it could be asked (not at a limit). */
  agentRecap?: string;
  /**
   * The follow-ups to carry, when the caller already worked them out (with
   * the runtime's hold reason); the same list must later go to
   * `markHandedOff`. Defaults to `carriedFollowUps(session)`.
   */
  followUps?: readonly QueuedMessage[];
}): string {
  const { session, offer } = input;
  const intent = freshHandoffIntent(session);
  const why =
    offer.reason === "limit"
      ? "hit its usage limit"
      : offer.reason === "switch"
        ? `the user chose to continue in ${offer.to}`
        : offer.contextUsed === undefined
        ? "grew long"
        : `grew long (${Math.round(offer.contextUsed / 1000)}K tokens of context)`;
  const workCwd = session.worktreeCwd || session.cwd;
  const where = session.branch
    ? `${workCwd} on branch ${session.branch}`
    : workCwd;
  const agent = input.agentRecap?.trim() ?? "";
  const recap =
    agent.length >= MIN_AGENT_RECAP
      ? agent
      : buildDeterministicHandoff(session).trim();
  const sections = [
    `You are continuing work from another session ("${freshHandoffTitle(session)}"), which ${why}. ` +
      "This is a fresh session: the old thread is not loaded. " +
      (intent === "orchestrate"
        ? "Prepare the proposal only. Wait for the user to approve the assignment before implementing."
        : intent === "plan"
          ? "Continue planning only. Wait for the user to approve Build before implementing."
          : "Pick up where it left off and do not redo finished work."),
    `Working copy: ${where}. Run \`git status\` and ` +
      "`git log --oneline -5` first to see what is already done.",
  ];
  if (recap) sections.push(`<handoff>\n${recap}\n</handoff>`);
  const followUps = input.followUps ?? carriedFollowUps(session);
  if (followUps.length) {
    const lines = followUps.map(
      (row, index) => `${index + 1}. ${row.text.trim()}`,
    );
    sections.push(
      "The user had queued these follow-ups in the old session. " +
        (intent === "orchestrate"
          ? "Account for them in the proposal:\n"
          : intent === "plan"
            ? "Account for them in the plan:\n"
            : "Do them in order once you have picked up:\n") +
        lines.join("\n"),
    );
  }
  return sections.join("\n\n");
}

/**
 * Follow-ups still queued in the old chat that move into the fresh session's
 * brief. Left behind they would never send (the chat is at its limit) or
 * would run twice. Nothing moves while the user has the queue paused (a hold
 * the limit itself put on the queue does not count). These stay in the old
 * chat: rows held after a restart, habit turns, Mono notifications, a row being sent or
 * edited, rows with attachments (a brief is text only), plan or orchestrate requests
 * (the brief would run them as plain instructions, skipping their approval),
 * and slash commands, which only work typed on their own.
 */
export function carriedFollowUps(
  session: Session,
  // A runtime knows who holds its queue (`userPaused(snapshot.holds)`).
  userPaused?: boolean,
  holds = session.queueHolds,
): QueuedMessage[] {
  // On an app-drained queue, distinguish an earlier pause from the limit's own.
  const paused =
    userPaused ??
    (session.queueStatus === "paused" &&
      (!session.usageLimit || session.usageLimit.queueWasPaused));
  if (paused) return [];
  return (session.queuedMessages ?? []).filter(
    (row) =>
      !holds?.some((hold) => hold.owner === "quit" && hold.ids.includes(row.id)) &&
      !row.habitTurn &&
      !row.monoSessionCompletion &&
      (row.intent ?? "default") === "default" &&
      row.id !== session.sendingQueuedMessageId &&
      row.id !== session.editingQueuedMessageId &&
      row.attachments.length === 0 &&
      !row.noteCard &&
      !row.handoffCard &&
      row.text.trim().length > 0 &&
      !row.text.trimStart().startsWith("/"),
  );
}

/** Every link the chat already had, newest first, for a list of "Continued in". */
export function earlierLinks(session: Session): HandedOffLink[] {
  const all = [
    ...(session.handedOffTo ? [session.handedOffTo] : []),
    ...(session.handedOffEarlier ?? []),
  ];
  const seen = new Set<string>();
  return all
    .filter((link) =>
      seen.has(link.sessionId) ? false : (seen.add(link.sessionId), true),
    )
    .slice(0, 20);
}

/**
 * The old chat once its work has moved to `to`. Sets `handedOffTo`, clears
 * `usageLimit` (the limit is dealt with, so it stops needing the user), clears
 * `mergeTarget` (the fresh session now owns merging the shared working copy),
 * clears `handoffDismissedAt`, and drops the queued follow-ups the brief
 * carried (`carried`, the `carriedFollowUps` snapshot the brief was built
 * from) when they are still unchanged. Everything else is kept as is (the same
 * object is not mutated).
 */
export function markHandedOff(
  session: Session,
  to: HandedOffLink,
  carried: readonly QueuedMessage[] = [],
): Session {
  const next: Session = { ...session, handedOffTo: to };
  const earlier = earlierLinks(session);
  if (earlier.length) next.handedOffEarlier = earlier;
  // Only rows the brief really carried, unchanged: a follow-up added or
  // edited while the fresh session launched stays here.
  const moved = new Map(carried.map((row) => [row.id, row.text]));
  if (moved.size) {
    const kept = (session.queuedMessages ?? []).filter(
      (row) => moved.get(row.id) !== row.text,
    );
    if (kept.length) next.queuedMessages = kept;
    else delete next.queuedMessages;
  }
  delete next.usageLimit;
  delete next.mergeTarget;
  delete next.handoffDismissedAt;
  return next;
}

/** The chat after "Not now": remembers the context level so the offer waits. */
export function dismissHandoffOffer(session: Session): Session {
  return { ...session, handoffDismissedAt: session.context?.used ?? 0 };
}


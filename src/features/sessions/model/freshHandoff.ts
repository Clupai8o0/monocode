/**
 * Slot 6: hand a chat's work to a fresh session, with no compaction.
 *
 * At a usage limit, or once a thread grows past the context mark, the chat
 * offers "Hand off". A fresh session (new provider thread, often on another
 * account) starts in the same working copy from a short written brief; the old
 * chat says where the work went. Pure: the app glue creates the session.
 */
import { buildDeterministicHandoff } from "./handoff";
import type { HandedOffLink, Session } from "./session";

/** Context level (tokens) at which a long thread offers Hand off. */
export const DEFAULT_CONTEXT_MARK = 150_000;
/** After "Not now", offer again once the context has grown this much more. */
export const HANDOFF_OFFER_AGAIN_TOKENS = 50_000;
/** An agent-written recap shorter than this is ignored (use the app's own). */
export const MIN_AGENT_RECAP = 40;

export type HandoffOffer =
  | { reason: "limit" }
  | { reason: "long"; contextUsed: number };

/**
 * Should this chat offer "Hand off" now? Null when not.
 *
 * Never for a chat that already handed off (`handedOffTo`), an `ephemeral` or
 * `inboxAsk` chat, a remote chat (`cwd` starts with "remote://"), or one whose
 * working copy was removed (`worktreeRemoved`). Never while `busy`.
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
  void session;
  void contextMark;
  throw new Error("not built");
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
 * the whole <handoff> section is left out.
 */
export function buildFreshHandoffBrief(input: {
  session: Session;
  offer: HandoffOffer;
  /** A recap the old agent wrote, when it could be asked (not at a limit). */
  agentRecap?: string;
}): string {
  void input;
  throw new Error("not built");
}

/**
 * The old chat once its work has moved to `to`. Sets `handedOffTo`, clears
 * `usageLimit` (the limit is dealt with, so it stops needing the user), clears
 * `mergeTarget` (the fresh session now owns merging the shared working copy),
 * and clears `handoffDismissedAt`. Everything else is kept as is (the same
 * object is not mutated).
 */
export function markHandedOff(session: Session, to: HandedOffLink): Session {
  void session;
  void to;
  throw new Error("not built");
}

/** The chat after "Not now": remembers the context level so the offer waits. */
export function dismissHandoffOffer(session: Session): Session {
  void session;
  throw new Error("not built");
}

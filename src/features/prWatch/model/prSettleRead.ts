import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { cleanupCandidates } from "../../tidy/model/cleanupModel";
import { hasFolder } from "../../tidy/model/folderCleanup";
import type { SettleChat } from "./prSettle";

type ReadIo = {
  peek: (sessionId: string) => Promise<Session | null>;
  list: (cwd: string) => Promise<SessionSummary[]>;
};

type MergedCheck = (folder: {
  cwd: string;
  path: string;
  mergeTarget: string | null;
}) => Promise<{ removable: boolean; reason: string | null }>;

const NOTHING_HELD = {
  activeSessionId: undefined,
  busy: new Set<string>(),
  approval: new Set<string>(),
};

/**
 * The chat as it is saved now. Null when it is gone, or is a kind Tidy never
 * offers (a draft, a hidden launch, a Mono, a habit run, an orchestrator's
 * worker). An archived or pinned chat is still given: the caller drops it.
 * Throws when it cannot be read, or its folder changed between the two reads.
 */
export async function readSettleChat(sessionId: string, io: ReadIo): Promise<SettleChat | null> {
  const saved = await io.peek(sessionId);
  if (!saved) {
    return null;
  }
  const rows = await io.list(saved.cwd);
  const row = rows.find((entry) => entry.id === sessionId);
  if (!row) {
    return null;
  }
  const plain = { ...row, archived: false, pinned: false };
  if (cleanupCandidates([plain], NOTHING_HELD).length === 0) {
    return null;
  }
  if (hasFolder(row) && (saved.worktreeCwd !== row.worktreeCwd || saved.worktreeRemoved)) {
    throw new Error("The chat's folder changed.");
  }
  return { row, saved };
}

/**
 * True when the chat's own folder is clean and its branch is merged, by git or
 * by the pull request's proof. A failed check counts as not proven.
 */
export async function folderMergedByPr(chat: SettleChat, check: MergedCheck): Promise<boolean> {
  const saved = chat.saved;
  if (!saved?.worktreeCwd || !saved.mergeTarget || saved.worktreeRemoved) {
    return false;
  }
  try {
    const result = await check({
      cwd: saved.cwd,
      path: saved.worktreeCwd,
      mergeTarget: saved.mergeTarget,
    });
    return result.removable;
  } catch {
    return false;
  }
}

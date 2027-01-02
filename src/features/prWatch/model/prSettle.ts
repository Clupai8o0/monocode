import type { PrEvent } from "../data/prWatchApi";
import { isFeatureOn } from "../../switches/model/featureSwitches";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { offerArchiveUndo, undoArchive } from "../../tidy/model/archiveUndo";
import { isHeld } from "../../tidy/model/cleanupModel";
import { hasFolder } from "../../tidy/model/folderCleanup";
import { queuedNow } from "../../tidy/model/settled";

export type SettleChoice = "archive" | "wait" | "drop";

/** A chat from the list, plus whether this window is in the middle of it. */
export type SettleChat = SessionSummary & {
  /** This window is reading this chat. */
  reading?: boolean;
  working?: boolean;
  queued?: boolean;
  /** An approval or a question. */
  needsYou?: boolean;
};

export type SettleDeps = {
  chats: readonly SettleChat[];
  /** The chat again, just before archiving. Null means it is gone. */
  reread: (sessionId: string) => Promise<SettleChat | null>;
  /**
   * The quiet archive Settle all uses. False means it was refused.
   * The saved chat is the one `reread` just returned.
   */
  archive: (
    sessionId: string,
    mode: { quiet: true; saved: SettleChat },
  ) => Promise<boolean>;
  take: (sessionId: string, kind: PrEvent["kind"]) => Promise<PrEvent | null>;
  /** When omitted, the prMergedSettles switch, which is on by default. */
  setting?: boolean;
  toast: (text: string, undo: () => void | Promise<unknown>) => void;
};

function busy(chat: SettleChat): boolean {
  return (
    isHeld(chat.id, {
      activeSessionId: chat.reading ? chat.id : undefined,
      busy: { has: (id) => id === chat.id && chat.working === true },
      approval: { has: (id) => id === chat.id && chat.needsYou === true },
    }) ||
    chat.queued === true ||
    queuedNow(chat.id)
  );
}

export function settleDecision(chat: SettleChat | null, setting: boolean): SettleChoice {
  if (!setting) {
    return "drop";
  }
  // A chat this window does not have is another window's to settle.
  if (!chat || busy(chat)) {
    return "wait";
  }
  if (chat.archived) {
    return "drop";
  }
  return "archive";
}

function settingOn(deps: SettleDeps): boolean {
  if (deps.setting !== undefined) {
    return deps.setting;
  }
  return isFeatureOn("prMergedSettles");
}

/**
 * One window settles a linked pull request. `merged` archives the chat when
 * it is idle. `closed` is taken and dropped. The worktree folder is not
 * removed here: the archive Undo's deferral is the same one Tidy already uses.
 */
export async function settleMergedPr(event: PrEvent, deps: SettleDeps): Promise<void> {
  if (event.kind === "closed") {
    await deps.take(event.sessionId, "closed");
    return;
  }
  if (event.kind !== "merged") {
    return;
  }
  const setting = settingOn(deps);
  const current = deps.chats.find((row) => row.id === event.sessionId) ?? null;
  let decision = settleDecision(current, setting);
  let fresh: SettleChat | null = null;
  if (decision === "archive") {
    // The event is taken only once the fresh read still says archive, so a
    // chat that turned busy keeps its event for the next poll.
    fresh = await deps.reread(event.sessionId);
    decision = settleDecision(fresh?.id === event.sessionId ? fresh : null, setting);
  }
  if (decision === "wait") {
    return;
  }
  const taken = await deps.take(event.sessionId, "merged");
  if (decision !== "archive" || !taken || !fresh) {
    return;
  }
  const archived = await deps.archive(fresh.id, { quiet: true, saved: fresh });
  if (!archived) {
    return;
  }
  offerArchiveUndo([
    {
      id: fresh.id,
      summary: fresh,
      deferFolder: hasFolder(fresh),
    },
  ]);
  deps.toast(`PR #${event.number} merged: chat archived`, () => undoArchive());
}

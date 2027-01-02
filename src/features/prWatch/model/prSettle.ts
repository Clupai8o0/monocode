import type { PrEvent } from "../data/prWatchApi";
import { isFeatureOn } from "../../switches/model/featureSwitches";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import type { ArchiveMode } from "../../tidy/model/archiveRefusals";
import { offerArchiveUndo } from "../../tidy/model/archiveUndo";
import { hasFolder } from "../../tidy/model/folderCleanup";

export type SettleChoice = "archive" | "wait" | "drop";

/** A chat read fresh: its list row, and the saved record that has its merge target. */
export type SettleChat = { row: SessionSummary; saved: Session | null };

export type SettleDeps = {
  /** Being read in this window, working, queued, or waiting on the person. Asked fresh each time. */
  held: (sessionId: string) => boolean;
  /** Null means the chat is gone. A throw means it could not be read just now. */
  read: (sessionId: string) => Promise<SettleChat | null>;
  /** True when git and the pull request prove nothing in the chat's own folder is unmerged or unsaved. */
  folderMerged: (chat: SettleChat) => Promise<boolean>;
  /** The quiet archive Settle all uses. False means it was refused. */
  archive: (
    sessionId: string,
    mode: Extract<ArchiveMode, { quiet: true }>,
  ) => Promise<boolean>;
  /** Another window runs the chat: settling it is that window's. A throw counts as yes. */
  elsewhere?: (sessionId: string) => Promise<boolean>;
  take: (sessionId: string, kind: PrEvent["kind"]) => Promise<PrEvent | null>;
  /** When omitted, the prMergedSettles switch, which is on by default. */
  setting?: boolean;
};

/** A refused archive is tried again on the next polls, this many times in all. */
const TRIES = 3;

const refused = new Map<string, number>();
const running = new Set<string>();
/** Events whose chat was found archived on the last poll. */
const seenArchived = new Set<string>();
/** Events this window archived the chat for, whose take failed. */
const untaken = new Set<string>();

function eventKey(event: PrEvent): string {
  return JSON.stringify([event.sessionId, event.repo, event.number]);
}

export function resetPrSettle() {
  refused.clear();
  running.clear();
  seenArchived.clear();
  untaken.clear();
}

export function settleChoice(now: {
  setting: boolean;
  held: boolean;
  chat: SettleChat | null;
}): SettleChoice {
  if (!now.setting) {
    return "drop";
  }
  if (now.held) {
    return "wait";
  }
  // Pinned chats are kept on purpose, as Tidy and Settle all keep them.
  if (!now.chat || now.chat.row.archived || now.chat.row.pinned) {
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
 * Settles a linked pull request. `closed` is taken and dropped. `merged`
 * archives the chat when nothing holds it, and only then takes the event, so
 * a refused archive is tried again on the next poll. The worktree folder is
 * not removed here: the archive Undo's wait is the one Tidy already uses,
 * and the removal has its own checks.
 */
export async function settleMergedPr(event: PrEvent, deps: SettleDeps): Promise<void> {
  const id = event.sessionId;
  if (event.kind === "closed") {
    await deps.take(id, "closed");
    return;
  }
  if (event.kind !== "merged" || running.has(id)) {
    return;
  }
  running.add(id);
  try {
    await settle(event, deps);
  } finally {
    running.delete(id);
  }
}

async function settle(event: PrEvent, deps: SettleDeps): Promise<void> {
  const id = event.sessionId;
  const key = eventKey(event);
  if (untaken.has(key) || seenArchived.has(key)) {
    // Archived already, here or as seen on the last poll. The chat may be
    // back by Undo since: the event is only taken, never archived for again.
    if (await deps.take(id, "merged")) {
      untaken.delete(key);
    }
    seenArchived.delete(key);
    refused.delete(id);
    return;
  }
  const setting = settingOn(deps);
  if (settleChoice({ setting, held: deps.held(id), chat: null }) === "wait") {
    return;
  }
  let chat: SettleChat | null = null;
  if (setting) {
    try {
      chat = await deps.read(id);
    } catch {
      return;
    }
  }
  const choice = settleChoice({ setting, held: deps.held(id), chat });
  if (choice === "wait") {
    return;
  }
  if (choice === "drop" || !chat) {
    refused.delete(id);
    // Another window may have archived the chat a moment ago and be about
    // to take the event for its Undo: it gets one poll to do so.
    if (setting && chat?.row.archived) {
      seenArchived.add(key);
      return;
    }
    await deps.take(id, "merged");
    return;
  }
  try {
    if (await deps.elsewhere?.(id)) {
      return;
    }
  } catch {
    return;
  }
  const folder = hasFolder(chat.row);
  let archived = false;
  try {
    const mergedByPr = folder && (await deps.folderMerged(chat));
    archived = await deps.archive(id, {
      quiet: true,
      saved: chat.saved,
      mergedByPr,
      check: () => {
        if (deps.held(id)) {
          throw new Error("The chat is in use.");
        }
      },
    });
  } catch {
    archived = false;
  }
  if (!archived) {
    // In use is not a refusal: the chat is tried again when it is free.
    if (deps.held(id)) {
      return;
    }
    const tries = (refused.get(id) ?? 0) + 1;
    if (tries < TRIES) {
      refused.set(id, tries);
      return;
    }
    // Still refused: the chat stays as it is, and the card says merged.
    refused.delete(id);
    await deps.take(id, "merged");
    return;
  }
  refused.delete(id);
  // Two windows can archive a chat open in neither. Only the one that gets
  // the event offers the Undo and later removes the folder. A take that
  // fails twice leaves the event: this window takes it on a later poll,
  // without a second archive, so an Undo used in between holds here.
  let taken: PrEvent | null;
  try {
    taken = await deps.take(id, "merged").catch(() => deps.take(id, "merged"));
  } catch {
    untaken.add(key);
    taken = event;
  }
  if (!taken) {
    return;
  }
  offerArchiveUndo([
    {
      id,
      summary: chat.row,
      deferFolder: folder,
      label: `PR #${event.number} merged: chat archived`,
    },
  ]);
}

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { hasFolder } from "../model/folderCleanup";
import { forgetCleanupRows, freshCleanupCandidate, restoreCleanupRows } from "../model/cleanupRows";
import { cleanupCandidates, type CleanupHeld } from "../model/cleanupModel";
import {
  archiveSelected,
  KEPT_CHANGED,
  KEPT_UNDO,
  noteArchiveRefusal,
  type ArchiveMode,
} from "../model/archiveRefusals";
import {
  archiveUndoMessage,
  archiveUndoRunning,
  archiveUndoRuns,
  archiveUndoSnapshot,
  archiveUndoVersion,
  noteArchivePlace,
  offerArchiveUndo,
  paintArchive,
  setArchiveRestorer,
  shownArchived,
  subscribeArchiveUndo,
  undoArchive,
} from "../model/archiveUndo";
import {
  cachedCloseState,
  closeEntry,
  closeStatesVersion,
  requestCloseState,
  subscribeCloseStates,
} from "../model/closeState";
import { queuedNow, settledChats } from "../model/settled";
import { ArchiveUndoToast } from "./ArchiveUndoToast";
import { SettledSection } from "./SettledSection";

type Props = {
  sessions: readonly SessionSummary[];
  busyIds: ReadonlySet<string>;
  waitingIds?: ReadonlySet<string>;
  needs?: { has(id: string): boolean } | null;
  /** Chats a snooze is hiding from the list. */
  snoozedIds?: ReadonlySet<string>;
  /** The chat being read. It is never offered. */
  activeSessionId?: string;
  /** False where the list is not this Mac's chats. The Undo still shows. */
  showSettled?: boolean;
  onArchive?: (
    id: string,
    archived: boolean,
    mode?: ArchiveMode,
  ) => Promise<boolean> | boolean | void;
  onOpen?: (id: string) => void;
};

type Rule = Pick<Props, "sessions" | "snoozedIds"> & { held: CleanupHeld };

/**
 * The chats Tidy would offer that are also not snoozed or queued. `shown`
 * counts a chat the list already painted as archived; the check made just
 * before an archive does not, since that paint is its own.
 */
function offered(rule: Rule, shown: boolean): SessionSummary[] {
  const rows = shown
    ? rule.sessions.map((session) => {
        const archived = shownArchived(session.id, session.archived);
        return archived === !!session.archived ? session : { ...session, archived };
      })
    : rule.sessions;
  return cleanupCandidates(rows, rule.held).filter(
    (session) => !rule.snoozedIds?.has(session.id) && !queuedNow(session.id),
  );
}

function settled(rows: readonly SessionSummary[]): SessionSummary[] {
  const safe = new Set(settledChats(rows.map((session) => ({
    id: session.id,
    close: cachedCloseState(session.id, session.updatedAt),
  }))).map((chat) => chat.id));
  return rows.filter((session) => safe.has(session.id));
}

/**
 * Settled chats and the one archive Undo. Paint the list first, then write,
 * so Settle and Undo show before the save comes back.
 */
export function SidebarSettle({
  sessions,
  busyIds,
  waitingIds,
  needs,
  snoozedIds,
  activeSessionId,
  showSettled = true,
  onArchive,
  onOpen,
}: Props) {
  useSyncExternalStore(subscribeCloseStates, closeStatesVersion);
  useSyncExternalStore(subscribeArchiveUndo, archiveUndoVersion);
  const [open, setOpen] = useState(false);
  const [reasons, setReasons] = useState<Readonly<Record<string, string>>>({});

  for (let index = 0; index < sessions.length; index++) {
    noteArchivePlace(sessions[index].id, index);
  }

  const rule: Rule = {
    sessions,
    snoozedIds,
    held: {
      activeSessionId,
      busy: { has: (id) => busyIds.has(id) || !!waitingIds?.has(id) },
      approval: { has: (id) => !!needs?.has(id) },
    },
  };
  // Read again before each archive: a chat can start working, need the
  // person or be opened while earlier ones are being archived.
  const latest = useRef(rule);
  latest.current = rule;

  const candidates = showSettled ? offered(rule, true) : [];
  const unread = candidates.filter(
    (session) => closeEntry(session.id)?.at !== session.updatedAt,
  );
  const unreadKey = unread.map((session) => `${session.id}@${session.updatedAt}`).join(",");
  const toRead = useRef(unread);
  toRead.current = unread;
  useEffect(() => {
    for (const session of toRead.current) {
      requestCloseState(session.id, session.updatedAt);
    }
  }, [unreadKey]);

  useEffect(() => setArchiveRestorer(async (row) => {
    if (row.disk) {
      return true;
    }
    const done = await onArchive?.(row.id, false);
    if (done !== false && row.summary) {
      restoreCleanupRows([{ ...row.summary, archived: false }]);
    }
    return done !== false;
  }), [onArchive]);

  const rows = settled(candidates);

  const settle = (ids: readonly string[]) => {
    if (!ids.length || !onArchive) {
      return;
    }
    setReasons({});
    paintArchive(ids, true);
    const presses = archiveUndoRuns();
    // The list can move to another project mid-batch. These chats still go.
    const clicked = new Map(latest.current.sessions.map((session) => [session.id, session]));
    const offeredNow = async (id: string) => {
      let rule = latest.current;
      if (!rule.sessions.some((session) => session.id === id)) {
        // Off the list: read its own project again, as Tidy does. A chat
        // deleted, archived, pinned or changed since the click is refused.
        const chat = clicked.get(id);
        const fresh = chat && await freshCleanupCandidate(chat, () => latest.current.held);
        rule = { ...latest.current, sessions: fresh ? [fresh] : [] };
      }
      return settled(offered(rule, false)).find((entry) => entry.id === id);
    };
    void (async () => {
      const one = async (id: string) => {
        // Undo was pressed while this batch ran: stop, do not archive more.
        if (archiveUndoRuns() !== presses) {
          noteArchiveRefusal(id, KEPT_UNDO);
          return false;
        }
        const row = await offeredNow(id);
        // A closed tab can still have unmerged work. Its merge target is
        // only in the full record, not in the sidebar summary.
        const saved = row && hasFolder(row) ? await peekSession(id) : null;
        if (!row || (hasFolder(row) &&
            (!saved || saved.worktreeCwd !== row.worktreeCwd || saved.worktreeRemoved)) ||
            // It can be opened or start working during that read.
            !(await offeredNow(id))) {
          noteArchiveRefusal(id, KEPT_CHANGED);
          return false;
        }
        // Those reads take time. Undo can be pressed during them.
        if (archiveUndoRuns() !== presses) {
          noteArchiveRefusal(id, KEPT_UNDO);
          return false;
        }
        const done = await onArchive(id, true, { quiet: true, saved });
        if (done === false) {
          return false;
        }
        // Offered one by one, so an Undo pressed mid-batch has them all.
        forgetCleanupRows([id]);
        offerArchiveUndo([{
          id,
          index: latest.current.sessions.findIndex((entry) => entry.id === id),
          summary: row,
          deferFolder: hasFolder(row),
        }]);
        return true;
      };
      const result = await archiveSelected(ids, async (id) => {
        let done = false;
        try {
          done = await one(id);
          return done;
        } finally {
          if (!done) {
            // Back in the list at once, and only now: by the end of the
            // batch the person may have archived it by hand.
            paintArchive([id], false);
          }
        }
      });
      if (result.archived.length < ids.length) {
        setReasons(Object.fromEntries(
          Object.entries(result.reasons).filter(([, reason]) => reason !== KEPT_UNDO),
        ));
      }
    })();
  };

  const undo = () => {
    const snap = archiveUndoSnapshot();
    // A press during an Undo adds nothing: what joined since keeps its own.
    if (!snap || archiveUndoRunning()) {
      return;
    }
    paintArchive(snap.rows.filter((row) => !row.disk).map((row) => row.id), false);
    void undoArchive().then((failed) => {
      if (failed.length) {
        paintArchive(failed.map((row) => row.id), true);
      }
    });
  };

  const snap = archiveUndoSnapshot();
  const toast = snap
    ? (snap.label ?? archiveUndoMessage(snap.rows.length, snap.merged))
    : null;

  return (
    <div className="relative shrink-0">
      <ArchiveUndoToast text={toast} onUndo={undo} />
      {showSettled ? (
        <SettledSection
          rows={rows}
          open={open}
          reasons={reasons}
          onToggle={() => setOpen((value) => !value)}
          onOpen={(id) => onOpen?.(id)}
          onSettle={(id) => settle([id])}
          onSettleAll={() => settle(rows.map((row) => row.id))}
        />
      ) : null}
    </div>
  );
}

import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { orchestrator } from "../../orchestration/model/orchestration";
import { usePrSettle } from "../../prWatch/hooks/usePrSettle";
import { shownNow } from "../../workspace/model/shownChats";
import { powerTimer } from "../../power/model/powerTimers";
import { pathKey, projectName } from "../../../shared/lib/paths";
import {
  cachedCloseState,
  closeEntry,
  closeStatesVersion,
  requestCloseState,
  subscribeCloseStates,
} from "../model/closeState";
import { cleanupCandidates, diskRows, isHeld, readyToClose } from "../model/cleanupModel";
import { hasFolder, removeFolders, type CheckFolderUse } from "../model/folderCleanup";
import {
  archiveUndoRuns,
  archiveUndoSnapshot,
  offerArchiveUndo,
  onArchiveUndoExpire,
  subscribeArchiveUndo,
  undoArchive,
} from "../model/archiveUndo";
import { queuedNow } from "../model/settled";
import { useFolderInfo } from "./useFolderInfo";
import {
  cachedCleanupRows,
  cleanupRowsVersion,
  forgetCleanupRows,
  freshCleanupCandidate,
  requestCleanupScan,
  restoreCleanupRows,
  subscribeCleanupRows,
} from "../model/cleanupRows";
import {
  archiveSelected,
  KEPT_CHANGED,
  KEPT_UNDO,
  KEPT_UNREADABLE,
  noteArchiveRefusal,
  type ArchiveMode,
} from "../model/archiveRefusals";
import { TidyButton } from "./TidyButton";
import { TidyPanel, type TidyRow, type TidyResult } from "./TidyPanel";

/** Starting up has enough to do; the count can wait a moment. */
const FIRST_SCAN_DELAY_MS = 4_000;
const RESCAN_EVERY_MS = 5 * 60_000;

type Props = {
  projectPaths: readonly string[];
  activeSessionId?: string;
  busySessionIds: ReadonlySet<string>;
  /** Sessions waiting on the user: never offered. */
  needsSessionIds: ReadonlySet<string>;
  openSessionIds: ReadonlySet<string>;
  checkFolderUse: CheckFolderUse;
  onArchive: (sessionId: string, archived: boolean, mode?: ArchiveMode) => Promise<boolean>;
  onOpenSession: (sessionId: string) => void;
};

/**
 * Slot 5: the top strip's "Tidy sessions". The count says how many sessions,
 * across every project, said they can close; the panel archives them, with
 * Undo.
 */
export const TidyControl = memo(function TidyControl({
  projectPaths,
  activeSessionId,
  busySessionIds,
  needsSessionIds,
  openSessionIds,
  checkFolderUse,
  onArchive,
  onOpenSession,
}: Props) {
  const [open, setOpen] = useState(false);
  useSyncExternalStore(subscribeCleanupRows, cleanupRowsVersion);
  useSyncExternalStore(subscribeCloseStates, closeStatesVersion);
  const runs = useSyncExternalStore(orchestrator.subscribe, orchestrator.snapshot);

  const pathsKey = projectPaths.join("\n");
  const paths = useRef(projectPaths);
  paths.current = projectPaths;
  useEffect(() => {
    const first = setTimeout(
      () => requestCleanupScan(paths.current, { now: true }),
      FIRST_SCAN_DELAY_MS,
    );
    const stop = powerTimer(
      () => requestCleanupScan(paths.current),
      RESCAN_EVERY_MS,
      "poll",
    );
    return () => {
      clearTimeout(first);
      stop();
    };
  }, [pathsKey]);

  // A session that just stopped working is the likeliest to be ready.
  const busyKey = [...busySessionIds].sort().join(",");
  const lastBusyKey = useRef(busyKey);
  useEffect(() => {
    if (lastBusyKey.current !== busyKey) {
      lastBusyKey.current = busyKey;
      requestCleanupScan(paths.current);
    }
  }, [busyKey]);

  const busy = new Set(busySessionIds);
  for (const run of runs) {
    if (run.status === "active" || run.status === "paused") busy.add(run.leadId);
  }
  const held = { activeSessionId, busy, approval: needsSessionIds };
  const all = cachedCleanupRows(projectPaths);
  const candidates = cleanupCandidates(all, held);
  const { folders, loading } = useFolderInfo(
    open ? [...candidates, ...all.filter((row) => row.archived)] : [],
    checkFolderUse,
  );
  const disk = open ? diskRows(all, folders) : [];
  const checkKey = candidates.map((c) => `${c.id}@${c.updatedAt}`).join(",");
  const latest = useRef(candidates);
  latest.current = candidates;
  useEffect(() => {
    for (const row of latest.current) requestCloseState(row.id, row.updatedAt);
  }, [checkKey]);

  const ready = readyToClose(
    candidates.map((c) => cachedCloseState(c.id, c.updatedAt)?.kind),
  );

  const rows: TidyRow[] = (open ? [...candidates, ...disk] : []).map((row) => ({
    id: row.id,
    title: row.title,
    cwd: row.cwd,
    projectName: projectName(row.cwd),
    updatedAt: row.updatedAt,
    disk: !!row.archived,
    folder: folders.get(row.id),
    close: row.archived ? null : cachedCloseState(row.id, row.updatedAt),
    checked: !!row.archived || closeEntry(row.id)?.at === row.updatedAt,
    open: openSessionIds.has(row.id),
  }));

  // Read again before each archive: a session can start working, need the
  // user or be opened while earlier ones are being archived.
  const guard = useRef({ ...held, openSessionIds });
  guard.current = { ...held, openSessionIds };
  usePrSettle({
    held: (id) => isHeld(id, guard.current) || queuedNow(id) || shownNow(id),
    archive: async (id, mode) => {
      const done = await onArchive(id, true, mode);
      if (done) forgetCleanupRows([id]);
      return done;
    },
  });

  // Summaries of what this panel archived, so Undo can put the rows back.
  const [batch, setBatch] = useState<TidyResult | null>(null);
  const [working, setWorking] = useState(false);
  const [folderReasons, setFolderReasons] = useState<Record<string, string>>({});
  const checkFolderUseRef = useRef(checkFolderUse);
  checkFolderUseRef.current = checkFolderUse;
  // An archive made elsewhere joins the same Undo, so the panel counts it too.
  useEffect(() => subscribeArchiveUndo(() => {
    const snap = archiveUndoSnapshot();
    setBatch((prev) => {
      if (!snap) return null;
      if (!prev || prev.retry) return prev;
      return { ...prev, archived: snap.rows.map((row) => row.id) };
    });
  }), []);
  useEffect(() => onArchiveUndoExpire((rows) => {
    const keepPaths = new Set<string>();
    for (const row of rows) {
      if (row.keepFolder && row.summary && hasFolder(row.summary)) {
        keepPaths.add(pathKey(row.summary.worktreeCwd));
      }
    }
    const targets = rows.flatMap((row) => {
      if (!row.deferFolder || !row.summary || !hasFolder(row.summary)) return [];
      if (keepPaths.has(pathKey(row.summary.worktreeCwd))) return [];
      return [row.summary];
    });
    if (!targets.length) return;
    setWorking(true);
    return removeFolders(
      targets,
      (id) => guard.current.openSessionIds.has(id) || isHeld(id, guard.current),
      checkFolderUseRef.current,
    ).then((reasons) => {
      setFolderReasons(reasons);
      setWorking(false);
      requestCleanupScan(paths.current, { now: true });
    });
  }), []);
  const offerRows = (rows: SessionSummary[], disk: boolean, keep = new Set<string>()) => {
    offerArchiveUndo(rows.map((row) => {
      const folder = hasFolder(row);
      const keptFolder = folder && keep.has(pathKey(row.worktreeCwd));
      return {
        id: row.id,
        summary: row,
        ...(disk ? { disk: true } : {}),
        deferFolder: folder && !keptFolder,
        ...(keptFolder ? { keepFolder: true } : {}),
      };
    }));
  };
  /** The panel's Undo covers what is still offered, not what Undo already took. */
  const showBatch = (kept: number, disk: boolean) => {
    const snap = archiveUndoSnapshot();
    setBatch(snap ? { archived: snap.rows.map((row) => row.id), kept, disk } : null);
  };
  const onArchiveIds = async (ids: string[], fromDisk = false) => {
    if (working) throw new Error("Tidy is still working.");
    setWorking(true);
    const byId = new Map((fromDisk ? disk : latest.current).map((row) => [row.id, row]));
    let offered = 0;
    const presses = archiveUndoRuns();
    setFolderReasons({});
    const result = await archiveSelected(ids, async (id) => {
      // Undo was pressed while this batch ran: stop, do not archive more.
      if (archiveUndoRuns() !== presses) {
        noteArchiveRefusal(id, KEPT_UNDO);
        return false;
      }
      const selected = byId.get(id);
      if (fromDisk) {
        if (!selected || !folders.get(id)?.removable) {
          noteArchiveRefusal(id, folders.get(id)?.reason ?? KEPT_CHANGED);
          return false;
        }
        offerRows([selected], true);
        offered += 1;
        return true;
      }
      let unreadable = false;
      const row = selected
        ? await freshCleanupCandidate(
            selected,
            () => guard.current,
            () => {
              unreadable = true;
            },
          )
        : undefined;
      if (!row) {
        noteArchiveRefusal(id, unreadable ? KEPT_UNREADABLE : KEPT_CHANGED);
        return false;
      }
      // A closed tab can still have unmerged work. Its merge target is
      // only in the full record, not in the sidebar summary.
      const saved = hasFolder(row) ? await peekSession(id) : null;
      if ((hasFolder(row) && (!saved || saved.worktreeCwd !== row.worktreeCwd || saved.worktreeRemoved)) ||
          isHeld(id, guard.current)) {
        noteArchiveRefusal(id, KEPT_CHANGED);
        return false;
      }
      const done = await onArchive(id, true, { quiet: true, saved });
      if (done) {
        // Offered one by one, so an Undo pressed mid-batch has them all.
        forgetCleanupRows([id]);
        offerRows([row], false);
        offered += 1;
      }
      return done;
    });
    setWorking(false);
    if (offered) showBatch(result.kept, fromDisk);
    return result;
  };
  /**
   * One Undo for everything still offered, wherever it was archived.
   * Returns the ids that could not be restored.
   */
  const onUndo = async (ids: string[]) => {
    const snap = archiveUndoSnapshot();
    if (!snap) return ids;
    const failed = await undoArchive(async (row) => {
      if (row.disk) return true;
      const ok = await onArchive(row.id, false);
      if (ok && row.summary) restoreCleanupRows([{ ...row.summary, archived: false }]);
      return ok;
    });
    const failedIds = failed.map((row) => row.id);
    setBatch(failedIds.length ? { archived: failedIds, kept: 0, retry: true } : null);
    return failedIds;
  };

  return (
    <>
      <TidyButton
        ready={ready}
        onClick={() => {
          setFolderReasons({});
          requestCleanupScan(paths.current, { now: true });
          setOpen(true);
        }}
      />
      {open ? (
        <TidyPanel
          rows={rows}
          now={Date.now()}
          onArchive={onArchiveIds}
          batch={batch}
          working={working}
          loading={loading}
          folderReasons={folderReasons}
          onDecide={async (id) => {
            const selected = latest.current.find((row) => row.id === id);
            if (!selected || !(await freshCleanupCandidate(selected, () => guard.current))) {
              throw new Error(KEPT_CHANGED);
            }
            let keepFolder = false;
            const done = await onArchive(id, true, {
              quiet: false,
              keepFolder: () => { keepFolder = true; },
            });
            if (done) {
              forgetCleanupRows([id]);
              // Include a decision made during the toast in the same Undo.
              const snap = batch?.retry ? null : archiveUndoSnapshot();
              const keep = new Set<string>();
              for (const row of snap?.rows ?? []) {
                if (row.keepFolder && row.summary && hasFolder(row.summary)) {
                  keep.add(pathKey(row.summary.worktreeCwd));
                }
              }
              if (keepFolder && hasFolder(selected)) keep.add(pathKey(selected.worktreeCwd));
              const previous = (snap?.rows ?? []).flatMap((row) => row.summary ? [row.summary] : []);
              offerRows([...previous, selected], false, keep);
              showBatch(Math.max(0, (batch?.kept ?? 1) - 1), false);
            }
            return done;
          }}
          onUndo={onUndo}
          onOpen={(id) => {
            setOpen(false);
            onOpenSession(id);
          }}
          onClose={() => setOpen(false)}
        />
      ) : null}
    </>
  );
});

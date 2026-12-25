import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { orchestrator } from "../../orchestration/model/orchestration";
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
import { deferFolderCleanup, hasFolder, removeFolders, type CheckFolderUse } from "../model/folderCleanup";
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

  // Summaries of what this panel archived, so Undo can put the rows back.
  const [batch, setBatch] = useState<TidyResult | null>(null);
  const [working, setWorking] = useState(false);
  const pending = useRef<{
    cancel: () => void;
    rows: SessionSummary[];
    disk: boolean;
    keep: Set<string>;
  } | null>(null);
  const [folderReasons, setFolderReasons] = useState<Record<string, string>>({});
  const offerUndo = (rows: SessionSummary[], kept: number, disk: boolean, keep = new Set<string>()) => {
    setBatch({ archived: rows.map((row) => row.id), kept, disk });
    const cancel = deferFolderCleanup(async () => {
      pending.current = null;
      setBatch(null);
      setWorking(true);
      const reasons = await removeFolders(
        rows.filter((row) => hasFolder(row) && !keep.has(pathKey(row.worktreeCwd))),
        (id) => guard.current.openSessionIds.has(id) || isHeld(id, guard.current),
        checkFolderUse,
      );
      setFolderReasons(reasons);
      setWorking(false);
      requestCleanupScan(paths.current, { now: true });
    });
    pending.current = { cancel, rows, disk, keep };
  };
  const onArchiveIds = async (ids: string[], fromDisk = false) => {
    if (working || (pending.current && !batch?.retry)) throw new Error("Tidy is still working.");
    pending.current = null;
    setBatch(null);
    setWorking(true);
    const byId = new Map((fromDisk ? disk : latest.current).map((row) => [row.id, row]));
    const selectedRows: SessionSummary[] = [];
    setFolderReasons({});
    const result = await archiveSelected(ids, async (id) => {
      const selected = byId.get(id);
      if (fromDisk) {
        if (!selected || !folders.get(id)?.removable) {
          noteArchiveRefusal(id, folders.get(id)?.reason ?? KEPT_CHANGED);
          return false;
        }
        selectedRows.push(selected);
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
      if (done) selectedRows.push(row);
      return done;
    });
    setWorking(false);
    if (!fromDisk) forgetCleanupRows(result.archived);
    if (selectedRows.length) offerUndo(selectedRows, result.kept, fromDisk);
    return result;
  };
  /** Returns the ids that could not be restored. */
  const onUndo = async (ids: string[]) => {
    const undo = pending.current;
    if (!undo) return ids;
    undo.cancel();
    if (undo.disk) {
      setBatch(null);
      pending.current = null;
      return [];
    }
    const restored: SessionSummary[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      if (!(await onArchive(id, false))) {
        failed.push(id);
        continue;
      }
      const row = undo.rows.find((entry) => entry.id === id);
      if (row) restored.push({ ...row, archived: false });
    }
    restoreCleanupRows(restored);
    if (!failed.length) pending.current = null;
    setBatch(failed.length ? { archived: failed, kept: 0, retry: true } : null);
    return failed;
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
              const previous = batch?.retry ? null : pending.current;
              previous?.cancel();
              const keep = previous?.keep ?? new Set<string>();
              if (keepFolder && hasFolder(selected)) keep.add(pathKey(selected.worktreeCwd));
              offerUndo([...(previous?.rows ?? []), selected], Math.max(0, (batch?.kept ?? 1) - 1), false, keep);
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

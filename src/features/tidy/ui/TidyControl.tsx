import { memo, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import { orchestrator } from "../../orchestration/model/orchestration";
import { powerTimer } from "../../power/model/powerTimers";
import { projectName } from "../../../shared/lib/paths";
import {
  cachedCloseState,
  closeEntry,
  closeStatesVersion,
  requestCloseState,
  subscribeCloseStates,
} from "../model/closeState";
import { cleanupCandidates, readyToClose } from "../model/cleanupModel";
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
  expectArchiveRefusal,
  KEPT_CHANGED,
  KEPT_NOT_TRIED,
  KEPT_UNKNOWN,
  KEPT_UNREADABLE,
  takeArchiveRefusal,
} from "../model/archiveRefusals";
import { TidyButton } from "./TidyButton";
import { TidyPanel, type TidyRow } from "./TidyPanel";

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
  onArchive: (sessionId: string, archived: boolean) => Promise<boolean>;
  onOpenSession: (sessionId: string) => void;
};

/**
 * Slot 5: the sidebar's "Tidy sessions". The count says how many sessions,
 * across every project, said they can close; the panel archives them, with
 * Undo.
 */
export const TidyControl = memo(function TidyControl({
  projectPaths,
  activeSessionId,
  busySessionIds,
  needsSessionIds,
  openSessionIds,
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
  const candidates = cleanupCandidates(cachedCleanupRows(projectPaths), held);
  const checkKey = candidates.map((c) => `${c.id}@${c.updatedAt}`).join(",");
  const latest = useRef(candidates);
  latest.current = candidates;
  useEffect(() => {
    for (const row of latest.current) requestCloseState(row.id, row.updatedAt);
  }, [checkKey]);

  const ready = readyToClose(
    candidates.map((c) => cachedCloseState(c.id, c.updatedAt)?.kind),
  );

  const rows: TidyRow[] = candidates.map((row) => ({
    id: row.id,
    title: row.title,
    cwd: row.cwd,
    projectName: projectName(row.cwd),
    updatedAt: row.updatedAt,
    close: cachedCloseState(row.id, row.updatedAt),
    checked: closeEntry(row.id)?.at === row.updatedAt,
    open: openSessionIds.has(row.id),
  }));

  // Read again before each archive: a session can start working, need the
  // user or be opened while earlier ones are being archived.
  const guard = useRef(held);
  guard.current = held;

  // Summaries of what this panel archived, so Undo can put the rows back.
  const archivedRows = useRef(new Map<string, SessionSummary>());
  const onArchiveIds = async (ids: string[]) => {
    const byId = new Map(latest.current.map((row) => [row.id, row]));
    const archived: string[] = [];
    const reasons: Record<string, string> = {};
    let stopped = false;
    for (const id of ids) {
      if (stopped) {
        reasons[id] = KEPT_NOT_TRIED;
        continue;
      }
      const selected = byId.get(id);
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
        reasons[id] = unreadable ? KEPT_UNREADABLE : KEPT_CHANGED;
        continue;
      }
      expectArchiveRefusal(id);
      const done = await onArchive(id, true).catch(() => false);
      const refusal = takeArchiveRefusal(id);
      if (!done) {
        reasons[id] = refusal?.trim() || KEPT_UNKNOWN;
        stopped = true;
        continue;
      }
      archived.push(id);
      archivedRows.current.set(id, row);
    }
    forgetCleanupRows(archived);
    return { archived, kept: ids.length - archived.length, reasons };
  };
  /** Returns the ids that could not be restored. */
  const onUndo = async (ids: string[]) => {
    const restored: SessionSummary[] = [];
    const failed: string[] = [];
    for (const id of ids) {
      if (!(await onArchive(id, false))) {
        failed.push(id);
        continue;
      }
      const row = archivedRows.current.get(id);
      archivedRows.current.delete(id);
      if (row) restored.push({ ...row, archived: false });
    }
    restoreCleanupRows(restored);
    return failed;
  };

  return (
    <>
      <TidyButton
        ready={ready}
        onClick={() => {
          requestCleanupScan(paths.current, { now: true });
          setOpen(true);
        }}
      />
      {open ? (
        <TidyPanel
          rows={rows}
          now={Date.now()}
          onArchive={onArchiveIds}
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

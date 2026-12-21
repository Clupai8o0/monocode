import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import type { CloseState } from "../model/closeState";
import { NEEDS_ANSWER } from "../model/archiveRefusals";
import {
  CLEANUP_FILTERS,
  cleanupAction,
  cleanupAge,
  cleanupResult,
  firstFilledFilter,
  folderSize,
  groupByProject,
  handoverLocation,
  inCleanupFilter,
  tickedByDefault,
  type CleanupFilter,
  type FolderInfo,
} from "../model/cleanupModel";
import { CloseBadge } from "./CloseBadge";

export type TidyRow = {
  id: string;
  title: string;
  cwd: string;
  projectName: string;
  updatedAt: number;
  /** null: no close line. */
  close: CloseState | null;
  /** The close line has been read (false = still reading). */
  checked: boolean;
  /** Open in a tab or pane. */
  open: boolean;
  disk?: boolean;
  folder?: FolderInfo;
};

export type TidyResult = {
  archived: string[];
  kept: number;
  reasons?: Readonly<Record<string, string>>;
  disk?: boolean;
  retry?: boolean;
};

type Props = {
  /** Already filtered to candidates by the caller. */
  rows: readonly TidyRow[];
  now: number;
  /** `reasons`: why each kept id was kept, shown under its row. */
  onArchive: (ids: string[], disk?: boolean) => Promise<TidyResult>;
  /** Kept in the control so closing and reopening cannot bypass Undo. */
  batch?: TidyResult | null;
  working?: boolean;
  loading?: boolean;
  folderReasons?: Readonly<Record<string, string>>;
  onDecide?: (id: string) => Promise<boolean>;
  /** Resolves with the ids that could not be restored. */
  onUndo: (ids: string[]) => Promise<string[]>;
  onOpen: (id: string) => void;
  onClose: () => void;
};

function resultText(result: TidyResult) {
  if (result.retry) return `Could not restore ${result.archived.length}. Try Undo again.`;
  if (result.disk) return `${result.archived.length} queued for removal.`;
  return cleanupResult(result.archived.length, result.kept);
}

const actionClass = "shrink-0 rounded-md px-2 py-1 text-[12px] font-medium text-accent hover:bg-content/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40";

/** Archives sessions from every project at once, sorted by their close line. */
export function TidyPanel(props: Props) {
  return (
    <Modal
      size="md"
      title="Tidy sessions"
      onClose={props.onClose}
      fitViewport
      className="[&>.modal-panel>div]:flex [&>.modal-panel>div]:flex-col"
    >
      <TidyPanelContent {...props} />
    </Modal>
  );
}

/** The panel's body, apart from the modal so it can render on its own. */
export function TidyPanelContent({
  rows,
  now,
  onArchive,
  batch,
  working,
  loading,
  folderReasons,
  onDecide,
  onUndo,
  onOpen,
}: Props) {
  const [removed, setRemoved] = useState<ReadonlySet<string>>(() => new Set());
  const listed = rows.filter((row) => row.disk || !removed.has(row.id));
  const inFilter = (row: TidyRow, filter: CleanupFilter) =>
    row.disk ? filter === "disk" : inCleanupFilter(row.updatedAt, row.close?.kind, filter, now);
  const count = (filter: CleanupFilter) =>
    listed.filter((row) => inFilter(row, filter)).length;

  // Follows the first filled filter until the user picks one: close lines
  // are still being read when the panel opens.
  const [chosen, setChosen] = useState<CleanupFilter | null>(null);
  const filter = chosen ?? firstFilledFilter(count);
  // Only the user's own ticks; everything else follows `tickedByDefault`, so a
  // row that finishes reading its close line picks up its default.
  const [ticks, setTicks] = useState<ReadonlyMap<string, boolean>>(
    () => new Map(),
  );
  const [busy, setBusy] = useState<"archive" | "undo" | "decide" | null>(null);
  const [lastResult, setResult] = useState<TidyResult | null>(null);
  const result = batch === undefined ? lastResult : batch ?? (lastResult?.archived.length ? null : lastResult);
  const pending = !!batch && !batch.retry;
  const [error, setError] = useState<string | null>(null);
  const [refusals, setKeptWhy] = useState<Readonly<Record<string, string>>>({});
  const keptWhy = { ...refusals, ...folderReasons };
  // Titles at the moment of archiving: a kept row can drop off the list (it
  // started working, say), and its reason must still show somewhere.
  const [keptTitles, setKeptTitles] = useState<ReadonlyMap<string, string>>(
    () => new Map(),
  );

  const shown = listed.filter((row) => inFilter(row, filter));
  const disk = filter === "disk";
  // Regrouping the Disk list by project would undo its global size order.
  const groups = disk ? shown.map((row) => ({ cwd: row.cwd, rows: [row] })) : groupByProject(shown);
  // Off this tab counts too: a kept row can move to another tab or go.
  const shownIds = new Set(shown.map((row) => row.id));
  const keptOffList = Object.entries(keptWhy).filter(
    ([id]) => !shownIds.has(id),
  );
  const isTicked = (row: TidyRow) =>
    disk && (!row.folder?.removable || !!folderReasons?.[row.id]) ? false :
    ticks.get(row.id) ??
    tickedByDefault(row.close?.kind, filter, row.open, row.checked, row.folder?.removable);
  const ticked = shown.filter(isTicked);
  const tickedIds = ticked.map((row) => row.id);

  const chooseFilter = (next: CleanupFilter) => {
    setChosen(next);
    setTicks(new Map());
  };

  const toggle = (row: TidyRow) => {
    setChosen(filter);
    const next = new Map(ticks);
    next.set(row.id, !isTicked(row));
    setTicks(next);
  };

  const archive = async () => {
    if (tickedIds.length === 0 || busy || working || pending) {
      return;
    }
    setBusy("archive");
    setChosen(filter);
    setError(null);
    setKeptWhy({});
    setKeptTitles(new Map(rows.map((row) => [row.id, row.title])));
    try {
      const { archived, kept, reasons = {} } = await onArchive(tickedIds, disk);
      setKeptWhy(reasons);
      if (!disk) setRemoved((prev) => new Set([...prev, ...archived]));
      setResult({ archived, kept, disk });
    } catch {
      setError("Could not archive. Nothing was changed.");
    } finally {
      setBusy(null);
    }
  };

  const decide = async (id: string) => {
    if (!onDecide || busy) return;
    setBusy("decide");
    setError(null);
    try {
      if (await onDecide(id)) {
        setRemoved((prev) => new Set([...prev, id]));
        setKeptWhy((prev) => {
          const next = { ...prev };
          delete next[id];
          return next;
        });
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(null);
    }
  };

  const undo = async () => {
    if (!result || busy) {
      return;
    }
    setBusy("undo");
    setError(null);
    try {
      const failed = new Set(await onUndo(result.archived));
      const back = new Set(result.archived.filter((id) => !failed.has(id)));
      setRemoved((prev) => new Set([...prev].filter((id) => !back.has(id))));
      if (failed.size === 0) {
        setResult(null);
      } else {
        // Keep Undo for the ones still archived, so it can be tried again.
        setResult({
          retry: true,
          kept: 0,
          archived: [...failed],
        });
      }
    } catch {
      setError("Could not restore them. They are in the Archived filter.");
    } finally {
      setBusy(null);
    }
  };

  return (
    <div data-tidy-panel="" className="flex min-h-0 flex-col gap-3 px-4 pt-3 pb-4">
      <div className="flex shrink-0 flex-col gap-1.5">
        <div
          role="tablist"
          aria-label="Which sessions"
          className="flex flex-wrap gap-1"
        >
          {CLEANUP_FILTERS.map((choice) => {
            const selected = choice.id === filter;
            return (
              <button
                key={choice.id}
                type="button"
                role="tab"
                aria-selected={selected}
                data-tidy-filter={choice.id}
                onClick={() => chooseFilter(choice.id)}
                className={`flex h-7 items-center gap-1.5 rounded-md px-2 text-[12px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent ${
                  selected
                    ? "bg-content/10 font-medium text-content"
                    : "text-content/60 hover:bg-content/5 hover:text-content"
                }`}
              >
                <span>{choice.label}</span>
                <span className="tabular-nums text-content/45">
                  {count(choice.id)}
                </span>
              </button>
            );
          })}
        </div>
        <p className="text-[11px] text-content/45">
          {disk ? "Remove folders only. Chats and branches stay." :
            "Archived chats stay in the Archived filter and can be restored."}
        </p>
      </div>

      {shown.length === 0 ? (
        <p className="py-6 text-center text-[12px] text-content/50">
          {disk && loading ? "Checking folders…" : "Nothing here."}
        </p>
      ) : (
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain">
          {groups.map((group) => (
            <section key={disk ? group.rows[0].id : group.cwd} className="flex flex-col gap-0.5">
              <h3
                title={group.cwd}
                className="truncate px-1 text-[11px] font-medium text-content/50"
              >
                {group.rows[0].projectName}
              </h3>
              {group.rows.map((row) => (
                <TidyRowItem
                  key={row.id}
                  row={row}
                  now={now}
                  ticked={isTicked(row)}
                  kept={keptWhy[row.id]}
                  disabled={busy !== null}
                  stale={filter === "stale"}
                  onDecide={() => decide(row.id)}
                  onToggle={() => toggle(row)}
                  onOpen={() => onOpen(row.id)}
                />
              ))}
            </section>
          ))}
        </div>
      )}

      {keptOffList.length > 0 ? (
        <ul data-tidy-kept-off-list="" className="flex max-h-24 shrink-0 flex-col gap-0.5 overflow-y-auto overscroll-contain text-[11px] text-amber-400">
          {keptOffList.map(([id, why]) => (
            <li key={id} className="shrink-0 truncate" title={why}>
              {why.startsWith(NEEDS_ANSWER) ? (
                <>
                  <button type="button" className={actionClass} disabled={!!busy} onClick={() => decide(id)}>Decide</button>
                  {keptTitles.get(id)} · {why}
                </>
              ) : <>Kept {keptTitles.get(id) ?? "a chat"}: {why}</>}
            </li>
          ))}
        </ul>
      ) : null}

      <div className="flex shrink-0 items-center gap-2 pt-1">
        <div
          role="status"
          className="flex min-w-0 flex-1 items-center gap-2 text-[12px]"
        >
          {error ? <span className="text-red-400">{error}</span> : null}
          {result ? (
            <>
              {!error ? <span className="min-w-0 text-content/70">{resultText(result)}</span> : null}
              {result.archived.length > 0 ? (
                <button
                  type="button"
                  data-tidy-undo=""
                  disabled={busy !== null}
                  onClick={undo}
                  className="shrink-0 rounded-md px-2 py-1 font-medium text-accent hover:bg-content/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent disabled:opacity-40"
                >
                  {busy === "undo" ? "Restoring…" : "Undo"}
                </button>
              ) : null}
            </>
          ) : null}
        </div>
        <button
          type="button"
          data-tidy-archive=""
          disabled={tickedIds.length === 0 || busy !== null || working || pending}
          onClick={archive}
          className="shrink-0 rounded-md bg-accent px-3 py-1.5 text-[12px] font-medium text-white hover:brightness-110 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-1 disabled:opacity-40 disabled:hover:brightness-100"
        >
          {busy === "archive" ? (disk ? "Removing…" : "Archiving…") :
            cleanupAction(filter, ticked.map((row) => row.folder))}
        </button>
      </div>
    </div>
  );
}

function TidyRowItem({
  row,
  now,
  ticked,
  kept,
  disabled,
  stale,
  onDecide,
  onToggle,
  onOpen,
}: {
  row: TidyRow;
  now: number;
  ticked: boolean;
  /** Why the last Archive kept this row. */
  kept?: string;
  disabled: boolean;
  stale: boolean;
  onDecide: () => void;
  onToggle: () => void;
  onOpen: () => void;
}) {
  const question = kept?.startsWith(NEEDS_ANSWER);
  const reason = kept ?? row.folder?.reason;
  const bytes = row.folder?.bytes;
  const handover =
    row.close?.kind === "handover" && row.close.detail
      ? handoverLocation(row.close.detail, row.cwd)
      : null;
  return (
    <div
      data-tidy-row={row.id}
      className="flex items-start gap-2 rounded-md px-1 py-1 hover:bg-content/5"
    >
      <input
        type="checkbox"
        checked={ticked}
        disabled={disabled || (!!row.disk && (!row.folder?.removable || !!kept))}
        onChange={onToggle}
        aria-label={`${row.disk ? "Remove folder for" : "Archive"} ${row.title}`}
        className="mt-[3px] shrink-0 accent-accent"
      />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <div className="flex min-w-0 items-center gap-2">
          <button
            type="button"
            onClick={onOpen}
            title="Open session"
            className="min-w-0 truncate rounded-sm text-left text-[13px] leading-snug text-content/90 hover:text-content hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent"
          >
            {row.title}
          </button>
          {row.open && !stale ? (
            <span className="shrink-0 text-[11px] text-content/45">Open</span>
          ) : null}
          {!row.checked ? (
            <span className="shrink-0 text-[11px] text-content/45">
              Reading…
            </span>
          ) : null}
          <span className="ml-auto flex shrink-0 items-center gap-2">
            {bytes != null ? (
              <span className="text-[11px] tabular-nums text-content/45" title={row.folder?.path}>
                {row.folder?.removable && !kept ? "frees " : ""}{folderSize(bytes)}
              </span>
            ) : null}
            {row.close ? <CloseBadge state={row.close} /> : null}
            <span className="text-[11px] tabular-nums text-content/45">
              {cleanupAge(now - row.updatedAt)}
            </span>
          </span>
        </div>
        {stale && row.close?.detail ? (
          <span title={row.close.detail} className="truncate text-[11px] text-content/50">
            {row.close.detail}
          </span>
        ) : null}
        {handover ? (
          <span
            title={row.close?.detail}
            className="truncate text-[11px] text-content/50"
          >
            {handover}
          </span>
        ) : null}
        {reason ? (
          <span
            data-tidy-kept=""
            title={reason}
            className="line-clamp-2 text-[11px] text-amber-400"
          >
            {question ? reason : `Kept: ${reason}`}
          </span>
        ) : null}
      </div>
      {stale ? <button type="button" className={actionClass} disabled={disabled} onClick={onOpen}>Open</button> : null}
      {question ? <button type="button" className={actionClass} disabled={disabled} onClick={onDecide}>Decide</button> : null}
    </div>
  );
}

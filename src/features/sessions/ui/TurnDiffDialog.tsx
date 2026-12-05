import { useEffect, useMemo, useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { formatInteger } from "../../../shared/lib/numbers";
import type { CheckpointFile } from "../model/checkpoint";
import { turnDiff, turnFileDiff } from "../model/turnHistory";
import { prepareUnifiedDiff } from "../../source-control/model/diffWorker";
import type { UnifiedFileDiff } from "../../source-control/model/unifiedDiff";
import {
  UnifiedDiffView,
  type UnifiedDiffFileModel,
} from "../../source-control/ui/UnifiedDiffView";

type LoadedFile = {
  relative: string;
  binary: boolean;
  tooLarge: boolean;
  unified: UnifiedFileDiff | null;
  error?: string;
};

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

export function statusLetter(status: string): string {
  if (status === "added" || status === "untracked") return "A";
  if (status === "deleted") return "D";
  return "M";
}

function statusTone(status: string): string {
  if (status === "added" || status === "untracked") return "text-diff-add-fg";
  if (status === "deleted") return "text-diff-del-fg";
  return "text-amber-400";
}

function statusName(status: string): string {
  if (status === "added" || status === "untracked") return "Added";
  if (status === "deleted") return "Deleted";
  return "Modified";
}

/** Slot 3: every file one turn changed, and the selected file's diff. */
export function TurnDiffDialog({
  sessionId,
  turnId,
  onClose,
}: {
  sessionId: string;
  turnId: string;
  onClose: () => void;
}) {
  const [files, setFiles] = useState<CheckpointFile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [loaded, setLoaded] = useState<LoadedFile | null>(null);

  useEffect(() => {
    let disposed = false;
    setFiles(null);
    setError(null);
    turnDiff(sessionId, turnId).then(
      (status) => {
        if (disposed) return;
        setFiles(status.files);
        setSelected((current) => current ?? status.files[0]?.relative ?? null);
      },
      (caught: unknown) => {
        if (disposed) return;
        setError(message(caught));
        setFiles([]);
      },
    );
    return () => {
      disposed = true;
    };
  }, [sessionId, turnId]);

  useEffect(() => {
    if (!selected) return;
    const controller = new AbortController();
    setLoaded(null);
    void (async () => {
      let next: LoadedFile;
      try {
        const diff = await turnFileDiff(sessionId, turnId, selected);
        next = {
          relative: selected,
          binary: diff.binary,
          tooLarge: diff.tooLarge,
          unified:
            diff.binary || diff.tooLarge
              ? null
              : await prepareUnifiedDiff(
                  diff.original,
                  diff.current,
                  controller.signal,
                  0,
                ),
        };
      } catch (caught: unknown) {
        // A newer selection cancelled this one; it shows its own result.
        if (controller.signal.aborted) return;
        next = {
          relative: selected,
          binary: false,
          tooLarge: false,
          unified: null,
          error: message(caught),
        };
      }
      if (!controller.signal.aborted) setLoaded(next);
    })();
    return () => controller.abort();
  }, [sessionId, turnId, selected]);

  const file = files?.find((entry) => entry.relative === selected) ?? null;
  const model = useMemo<UnifiedDiffFileModel[]>(() => {
    if (!file) return [];
    const ready = loaded?.relative === file.relative ? loaded : null;
    return [
      {
        id: file.relative,
        path: file.path,
        label: file.relative,
        binary: ready?.binary,
        tooLarge: ready?.tooLarge,
        emptyMessage: !ready
          ? "Loading…"
          : ready.error
            ? ready.error
            : ready.unified &&
                ready.unified.additions === 0 &&
                ready.unified.deletions === 0
              ? "No textual diff"
              : undefined,
        additions: file.additions,
        deletions: file.deletions,
        blocks: ready?.unified?.blocks ?? [],
      },
    ];
  }, [file, loaded]);

  const totals = useMemo(
    () =>
      (files ?? []).reduce(
        (sum, entry) => ({
          additions: sum.additions + entry.additions,
          deletions: sum.deletions + entry.deletions,
        }),
        { additions: 0, deletions: 0 },
      ),
    [files],
  );

  return (
    <Modal
      title="Changes in this turn"
      description={
        files && files.length
          ? `${files.length} ${files.length === 1 ? "file" : "files"} · +${formatInteger(totals.additions)} −${formatInteger(totals.deletions)}`
          : undefined
      }
      size="lg"
      onClose={onClose}
      className="h-[min(720px,calc(100dvh-80px))]"
    >
      <div className="flex h-full min-h-0 gap-3 p-3 pt-2 font-sans">
        {error ? (
          <div role="alert" className="m-auto max-w-sm text-center">
            <p className="text-[13px] text-content">
              Couldn’t load this turn’s changes
            </p>
            <p className="mt-1 text-[12px] text-content/50">{error}</p>
          </div>
        ) : files == null ? (
          <p className="m-auto text-[12px] text-content/45">Loading…</p>
        ) : files.length === 0 ? (
          <p className="m-auto text-[12px] text-content/45">
            This turn changed no files
          </p>
        ) : (
          <>
            <ul
              aria-label="Changed files"
              className="scrollbar-none w-56 shrink-0 overflow-y-auto"
            >
              {files.map((entry) => (
                <li key={entry.relative}>
                  <button
                    type="button"
                    title={entry.relative}
                    aria-current={entry.relative === selected || undefined}
                    data-turn-diff-file={entry.relative}
                    onClick={() => setSelected(entry.relative)}
                    className={`flex h-8 w-full min-w-0 items-center gap-2 rounded-md px-2 text-left text-[12px] ${
                      entry.relative === selected
                        ? "bg-content/8 text-content"
                        : "text-content/65 hover:bg-content/5 hover:text-content"
                    }`}
                  >
                    <span
                      title={statusName(entry.status)}
                      className={`w-3 shrink-0 font-mono text-[11px] font-semibold ${statusTone(entry.status)}`}
                    >
                      {statusLetter(entry.status)}
                    </span>
                    <span className="min-w-0 flex-1 truncate font-mono">
                      {entry.relative}
                    </span>
                    <span className="flex shrink-0 gap-1.5 text-[11px] font-semibold tabular-nums">
                      <span className="text-diff-add-fg">
                        +{formatInteger(entry.additions)}
                      </span>
                      <span className="text-diff-del-fg">
                        −{formatInteger(entry.deletions)}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
            <div className="relative min-h-0 min-w-0 flex-1">
              {file ? <UnifiedDiffView files={model} /> : null}
            </div>
          </>
        )}
      </div>
    </Modal>
  );
}

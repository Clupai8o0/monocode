import type { JSX } from "react";
import { AlertCircle, RotateCcw } from "../../../shared/ui/icons";

export type DiskChangeBarProps = {
  kind: "changed" | "deleted";
  fileName: string;
  dirty: boolean;
  busy: boolean;
  onReload: () => void;
  onKeepMine: () => void;
};

export function DiskChangeBar({
  kind,
  fileName,
  dirty,
  busy,
  onReload,
  onKeepMine,
}: DiskChangeBarProps): JSX.Element {
  const isDeleted = kind === "deleted";
  const detailText = isDeleted
    ? " was deleted on disk."
    : dirty
      ? " changed on disk. Your unsaved edits are kept until you choose."
      : " changed on disk.";
  const summaryText = `${fileName}${detailText}`;
  const stateClasses = busy
    ? "cursor-not-allowed opacity-50"
    : "hover:bg-content/15";
  const primaryStateClasses = busy
    ? "cursor-not-allowed opacity-50"
    : "hover:bg-content/20";

  return (
    <div
      role="alert"
      data-disk-change-bar=""
      className="flex h-8 shrink-0 items-center gap-2 bg-amber-500/10 px-3 text-[12px] text-content"
    >
      <AlertCircle
        className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
        strokeWidth={1.75}
        aria-hidden="true"
      />
      <span className="min-w-0 flex-1 truncate" title={summaryText}>
        <strong className="font-medium">{fileName}</strong>
        {detailText}
      </span>
      <div className="flex shrink-0 items-center gap-1.5">
        {!isDeleted && (
          <button
            type="button"
            data-action="reload"
            title="Drop your edits and load the version on disk"
            disabled={busy}
            onClick={onReload}
            className={`flex h-7 items-center gap-1.5 rounded-md bg-content/10 px-2.5 text-[12px] text-content ${stateClasses}`}
          >
            <RotateCcw
              className="size-3 shrink-0"
              strokeWidth={1.75}
              aria-hidden="true"
            />
            Reload
          </button>
        )}
        <button
          type="button"
          data-action="keep-mine"
          title={
            isDeleted
              ? "Save this file to disk again"
              : "Save your version over the one on disk"
          }
          disabled={busy}
          onClick={onKeepMine}
          className={`flex h-7 items-center gap-1.5 rounded-md bg-content/15 px-2.5 text-[12px] font-medium text-content ${primaryStateClasses}`}
        >
          {isDeleted ? "Save again" : "Keep mine"}
        </button>
      </div>
    </div>
  );
}

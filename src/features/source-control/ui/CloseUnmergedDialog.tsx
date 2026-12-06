import { useEffect, useRef } from "react";
import { Modal } from "../../../shared/ui/Modal";

/** "3 commits and uncommitted changes". */
export function unmergedWorkText(ahead: number, dirty: boolean): string {
  const commits =
    ahead > 0 ? `${ahead} ${ahead === 1 ? "commit" : "commits"}` : "";
  if (commits && dirty) return `${commits} and uncommitted changes`;
  if (commits) return commits;
  return dirty ? "uncommitted changes" : "no changes";
}

/**
 * Slot 3: closing or archiving a chat whose branch has unmerged work.
 * Merge back is the default; Discard deletes the branch and its changes.
 */
export function CloseUnmergedDialog({
  open,
  branch,
  target,
  ahead,
  dirty,
  onMerge,
  onKeep,
  onDiscard,
  onCancel,
}: {
  open: boolean;
  branch: string;
  target: string;
  ahead: number;
  dirty: boolean;
  onMerge: () => void;
  onKeep: () => void;
  onDiscard: () => void;
  onCancel: () => void;
}) {
  const mergeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (open) mergeRef.current?.focus();
  }, [open]);

  if (!open) return null;
  return (
    <Modal
      title="Merge this chat’s work?"
      size="sm"
      hideClose
      onClose={onCancel}
    >
      <div
        data-close-unmerged
        className="flex flex-col gap-4 p-4 pt-3 text-[12px]"
      >
        <p className="text-content/80">
          <span className="font-mono">{branch}</span> has{" "}
          {unmergedWorkText(ahead, dirty)} not merged into{" "}
          <span className="font-mono">{target}</span>.
        </p>
        <p className="text-[11px] text-content/50">
          Keep branch leaves the worktree and branch as they are. Discard
          removes the worktree and its uncommitted changes; commits stay on{" "}
          <span className="font-mono">{branch}</span>.
        </p>
        <div className="flex items-center gap-2">
          <button
            type="button"
            data-close-unmerged-discard
            title="Remove the worktree and its uncommitted changes"
            onClick={onDiscard}
            className="mr-auto rounded-md px-3 py-1.5 text-red-400 hover:bg-red-500/15 active:scale-[0.97]"
          >
            Discard
          </button>
          <button
            type="button"
            onClick={onCancel}
            className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
          >
            Cancel
          </button>
          <button
            type="button"
            onClick={onKeep}
            className="rounded-md px-3 py-1.5 hover:bg-content/8 active:scale-[0.97]"
          >
            Keep branch
          </button>
          <button
            ref={mergeRef}
            type="button"
            data-close-unmerged-merge
            onClick={onMerge}
            className="primary-action rounded-md px-3 py-1.5 font-medium active:scale-[0.97]"
          >
            Merge back
          </button>
        </div>
      </div>
    </Modal>
  );
}

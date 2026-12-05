import { useCallback, useEffect, useRef, useState } from "react";
import { Check, GitMerge } from "../../../shared/ui/icons";
import {
  hasUnmergedWork,
  worktreeMergeStatus,
  type MergeResult,
  type MergeStatus,
} from "../model/worktreeMerge";
import { MergeConflictCard } from "./MergeConflictCard";

type Outcome =
  { kind: "result"; result: MergeResult } | { kind: "error"; message: string };

function message(caught: unknown): string {
  return caught instanceof Error ? caught.message : String(caught);
}

/** "3 commits · uncommitted changes", or null when nothing is waiting. */
export function mergeWorkLabel(status: MergeStatus | null): string | null {
  if (!hasUnmergedWork(status)) return null;
  const parts: string[] = [];
  if (status!.ahead > 0) {
    parts.push(
      `${status!.ahead} ${status!.ahead === 1 ? "commit" : "commits"}`,
    );
  }
  if (status!.dirty) parts.push("uncommitted changes");
  return parts.join(" · ");
}

/** Only a chat's own `mc/` worktree with a known target merges back. */
export function canMergeBack(session: {
  worktreeCwd?: string;
  branch?: string;
  mergeTarget?: string;
}): boolean {
  return (
    !!session.worktreeCwd &&
    !!session.branch?.startsWith("mc/") &&
    !!session.mergeTarget
  );
}

/**
 * Slot 3: "Merge into <target>" for a chat's own worktree branch. Status is
 * read when the chat opens and when a turn ends, never on a timer; the
 * button hides when the branch has nothing to merge.
 */
export function MergeBackButton({
  cwd,
  worktreeCwd,
  branch,
  target,
  busy = false,
  onMergeBack,
  onAskAgentToFix,
  className,
}: {
  /** Project folder (the chat's `cwd`). */
  cwd: string;
  worktreeCwd?: string;
  branch?: string;
  target?: string;
  busy?: boolean;
  onMergeBack?: () => Promise<MergeResult>;
  onAskAgentToFix?: (conflicts: string[]) => void;
  className?: string;
}) {
  const eligible =
    !!onMergeBack && canMergeBack({ worktreeCwd, branch, mergeTarget: target });
  const [status, setStatus] = useState<MergeStatus | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [merging, setMerging] = useState(false);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const live = useRef(true);
  const generation = useRef(0);

  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);

  const load = useCallback(() => {
    if (!eligible || !worktreeCwd || !target) return;
    const current = ++generation.current;
    worktreeMergeStatus(cwd, worktreeCwd, target).then(
      (next) => {
        if (!live.current || current !== generation.current) return;
        setStatus(next);
        setStatusError(null);
      },
      (caught: unknown) => {
        if (!live.current || current !== generation.current) return;
        setStatus(null);
        setStatusError(message(caught));
      },
    );
  }, [eligible, cwd, worktreeCwd, target]);

  // On open, and again whenever the turn ends (busy → idle).
  useEffect(() => {
    if (!busy) load();
  }, [busy, load]);

  if (!eligible) return null;

  const merge = () => {
    if (!onMergeBack || merging) return;
    setMerging(true);
    setOutcome(null);
    onMergeBack().then(
      (result) => {
        if (!live.current) return;
        setMerging(false);
        setOutcome({ kind: "result", result });
        if (result.status !== "merged") load();
      },
      (caught: unknown) => {
        if (!live.current) return;
        setMerging(false);
        setOutcome({ kind: "error", message: message(caught) });
      },
    );
  };
  const dismiss = () => setOutcome(null);

  const result = outcome?.kind === "result" ? outcome.result : null;
  if (result?.status === "merged") {
    return (
      <div className={className}>
        <p
          role="status"
          data-merge-result="merged"
          className="flex items-center gap-1.5 font-sans text-[11px] text-content/55"
        >
          <Check className="size-3.5 text-diff-add-fg" strokeWidth={2} />
          Merged into {target}
          {result.removed ? " · worktree removed" : ""}
        </p>
      </div>
    );
  }

  const work = mergeWorkLabel(status);
  const showButton = merging || !!work;
  const notice =
    result?.status === "conflict" ? (
      <MergeConflictCard
        target={target!}
        conflicts={result.conflicts}
        onAskAgent={
          onAskAgentToFix
            ? () => {
                onAskAgentToFix(result.conflicts);
                dismiss();
              }
            : undefined
        }
        onDismiss={dismiss}
      />
    ) : result?.status === "blocked" || outcome?.kind === "error" ? (
      <InlineNotice
        text={
          outcome?.kind === "error"
            ? `Couldn’t merge: ${outcome.message}`
            : `Can’t merge yet: ${result?.reason ?? "the merge was blocked"}`
        }
        onDismiss={dismiss}
      />
    ) : result?.status === "nothing" ? (
      <InlineNotice text="Nothing to merge" onDismiss={dismiss} />
    ) : null;

  if (!showButton && !notice && !statusError) return null;

  return (
    <div className={className} data-merge-back>
      {showButton ? (
        <button
          type="button"
          disabled={merging}
          title={
            busy
              ? `Merge into ${target} once the agent finishes this turn`
              : `Commit leftover changes and merge ${branch} into ${target}`
          }
          onClick={merge}
          className="flex h-7 shrink-0 items-center gap-1.5 rounded-md bg-content/8 px-2.5 font-sans text-[11px] text-content/75 hover:bg-content/12 hover:text-content disabled:cursor-default disabled:opacity-70 disabled:hover:bg-content/8"
        >
          <GitMerge className="size-3.5" strokeWidth={1.75} />
          <span className="font-medium">
            {merging
              ? busy
                ? "Waiting for the turn to end…"
                : `Merging into ${target}…`
              : `Merge into ${target}`}
          </span>
          {!merging && work ? (
            <span data-merge-work className="text-content/45">
              {work}
            </span>
          ) : null}
        </button>
      ) : null}
      {!showButton && statusError && !notice ? (
        <p
          title={statusError}
          className="font-sans text-[11px] text-content/45"
        >
          Couldn’t check the branch for work to merge
        </p>
      ) : null}
      {notice}
    </div>
  );
}

function InlineNotice({
  text,
  onDismiss,
}: {
  text: string;
  onDismiss: () => void;
}) {
  return (
    <div
      role="status"
      className="flex max-w-full items-center gap-2 font-sans text-[11px] text-content/55"
    >
      <span className="min-w-0">{text}</span>
      <button
        type="button"
        onClick={onDismiss}
        className="shrink-0 rounded px-1 py-0.5 text-content/60 hover:bg-content/8 hover:text-content"
      >
        Dismiss
      </button>
    </div>
  );
}

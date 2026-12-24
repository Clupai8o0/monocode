// Slot 3 contract: merge a chat's own worktree branch back into its target.
// Backed by `src-tauri/src/worktree_merge.rs`.
import { invoke } from "@tauri-apps/api/core";
import { notifyGitChanged } from "../../../platform/tauri/fs";

export type MergeStatus = {
  branch: string;
  target: string;
  /** Commits on the branch not on the target. */
  ahead: number;
  behind: number;
  /** Uncommitted changes in the worktree (they get committed on merge). */
  dirty: boolean;
  /** Checkout that has the target branch checked out, if any. */
  targetCheckout: string | null;
  targetDirty: boolean;
  /** The worktree's folder and branch are both gone, so nothing was compared. */
  branchMissing?: boolean;
};

export type MergeResult = {
  status: "merged" | "nothing" | "conflict" | "blocked";
  commit: string | null;
  /** Files in conflict (status "conflict"). Nothing was changed. */
  conflicts: string[];
  /** Why it was blocked, in plain words. */
  reason: string | null;
  /** The worktree and branch were removed. */
  removed: boolean;
};

/** With `branch`, a worktree folder that was deleted reports that branch instead of failing. */
export function worktreeMergeStatus(
  cwd: string,
  path: string,
  target: string,
  branch?: string,
): Promise<MergeStatus> {
  return invoke<MergeStatus>("git_worktree_merge_status", {
    cwd,
    path,
    target,
    branch,
  });
}

/** Commit leftovers on the branch, merge it into `target`, remove the worktree. */
export async function mergeWorktreeBack(
  cwd: string,
  path: string,
  target: string,
  message: string,
): Promise<MergeResult> {
  const result = await invoke<MergeResult>("git_worktree_merge_back", {
    cwd,
    path,
    target,
    message,
  });
  notifyGitChanged();
  return result;
}

/** True when the chat has work a close would lose. */
export function hasUnmergedWork(status: MergeStatus | null): boolean {
  return !!status && (status.ahead > 0 || status.dirty);
}

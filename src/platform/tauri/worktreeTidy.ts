import { invoke } from "@tauri-apps/api/core";
import type { Worktree } from "../../features/source-control/model/worktrees";
import type { MergeResult } from "../../features/source-control/model/worktreeMerge";
import { recordWorktreeChange } from "../../shared/lib/gitCheckouts";
import { notifyGitChanged } from "./fs";

type Size = { path: string; bytes: number | null; error: string | null };
type Check = { removable: boolean; reason: string | null };
type Folder = { cwd: string; path: string; mergeTarget: string | null };

export function worktreeSizes(paths: string[]) {
  return invoke<Size[]>("worktree_sizes", { paths });
}

export function worktreeRemovalCheck(folder: Folder, exceptSessionIds: string[]) {
  return invoke<Check>("worktree_removal_check", { ...folder, exceptSessionIds });
}

export async function removeWorktreeIfSafe(folder: Folder, branch: string, sessionIds: string[]) {
  // Every selected chat should now be archived. Never exempt a reopened chat.
  const result = await invoke<{ sessionIds: string[]; projectCwd: string; partialReason?: string }>(
    "worktree_remove_if_safe", { ...folder, branch, sessionIds, exceptSessionIds: [] },
  );
  recordWorktreeChange(folder.path, "removed");
  notifyGitChanged({ cwd: folder.cwd });
  return result;
}

export async function restoreWorktree(cwd: string, path: string, branch: string, sessionIds: string[]) {
  const tree = await invoke<Worktree>("git_worktree_restore", { cwd, path, branch, sessionIds });
  recordWorktreeChange(tree.path, "created");
  notifyGitChanged({ cwd });
  return tree;
}

/** A manual merge from Decide may commit work, but Tidy owns any later removal. */
export async function mergeForTidy(cwd: string, path: string, target: string, message: string) {
  const result = await invoke<MergeResult>("git_worktree_merge_back", {
    cwd, path, target, message, keepWorktree: true,
  });
  notifyGitChanged({ cwd });
  return result;
}

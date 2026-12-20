import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { listWorktrees } from "../../features/source-control/model/worktrees";
import { useProjectBranchesState } from "../../features/source-control/hooks/useProjectBranches";
import { subscribeGitChanged } from "../../platform/tauri/fs";
import { REMOTE_PATH_PREFIX } from "../../shared/lib/remotePaths";
import {
  autoPicksVersion,
  decideAutoWorktree,
  loadAutoWorktreePolicy,
  noteAutoPick,
  otherSessionBusy,
  subscribeAutoPicks,
  subscribeAutoWorktreePolicy,
  subscribeBusySessions,
  userChoseWorkspace,
} from "./autoWorktree";
import type { WorkspaceMode } from "../../features/sessions/model/session";

export function useAutoWorktreePolicy() {
  return useSyncExternalStore(
    subscribeAutoWorktreePolicy,
    loadAutoWorktreePolicy,
  );
}

/** Applies the setting to a blank session while it can still choose. */
export function useAutoWorktree({
  sessionId,
  cwd,
  draft,
  mode,
  branch,
  onChange,
}: {
  sessionId: string;
  cwd: string;
  /** Local, blank, and not tied to a worktree yet. */
  draft: boolean;
  mode: WorkspaceMode | undefined;
  branch: string | undefined;
  onChange: (mode: WorkspaceMode, base?: string) => void;
}) {
  const policy = useAutoWorktreePolicy();
  useSyncExternalStore(subscribeAutoPicks, autoPicksVersion);
  const busy = useSyncExternalStore(subscribeBusySessions, () =>
    otherSessionBusy(sessionId, cwd),
  );
  const local = !cwd.startsWith(REMOTE_PATH_PREFIX) && cwd !== "~";
  const active =
    draft &&
    local &&
    policy !== "never" &&
    mode !== "worktree" &&
    !userChoseWorkspace(sessionId, cwd);
  const { branches, settled } = useProjectBranchesState(cwd, active);
  // Wait for the lookup, then stay in the folder on a fresh `git init`:
  // it has no commit to branch a worktree from.
  const picked = branch || branches?.current || undefined;
  const base =
    !settled || (branches?.unborn && picked === (branches.current ?? undefined))
      ? undefined
      : picked;
  const checkDirty = active && policy === "smart" && !busy;
  const draftKey = checkDirty ? `${sessionId}\0${cwd}` : null;
  const [dirtyFor, setDirtyFor] = useState<string | null>(null);
  const dirty = draftKey !== null && dirtyFor === draftKey;
  const inFlight = useRef<Promise<void> | null>(null);

  useEffect(() => {
    setDirtyFor(null);
    if (!draftKey) return;
    let live = true;
    let queued = false;
    const check = () => {
      if (!live || queued) return;
      // Wait for any previous draft's request, but never reuse its answer.
      if (inFlight.current) {
        queued = true;
        void inFlight.current.then(() => {
          queued = false;
          check();
        });
        return;
      }
      inFlight.current = listWorktrees(cwd, "own")
        .then(({ worktrees }) => {
          // Git changed since this read: the queued check decides instead.
          if (!live || queued) return;
          // Only the owner has a status. Its real path may differ from cwd.
          setDirtyFor(worktrees.some((tree) => tree.dirty) ? draftKey : null);
        })
        .catch(() => {
          // Not a repository, or Git is busy: leave the session where it is.
          if (live) setDirtyFor(null);
        })
        .finally(() => {
          inFlight.current = null;
        });
    };
    check();
    const unsubscribe = subscribeGitChanged(check);
    return () => {
      live = false;
      unsubscribe();
    };
  }, [cwd, draftKey]);

  useEffect(() => {
    if (!active || !base) return;
    const reason = decideAutoWorktree({
      policy,
      otherSessionBusy: busy,
      dirty,
    });
    if (!reason) return;
    noteAutoPick(sessionId, cwd, reason);
    onChange("worktree", base);
    // onChange is a fresh closure each render; the inputs above decide.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [active, base, busy, cwd, dirty, policy, sessionId]);
}

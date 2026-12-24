import { invoke } from "@tauri-apps/api/core";
import { appendReadyHandoff, buildDeterministicHandoff } from "../../sessions/model/handoff";
import {
  invokeWorkspace,
  notifyGitChanged,
  resolveProjectLocation,
} from "../../../platform/tauri/fs";
import { restoreWorktree } from "../../../platform/tauri/worktreeTidy";
import { isFilesystemTab, type FilePaneTab } from "../../workspace/model/layout";
import {
  recordWorktreeChange,
  rememberWorktrees,
  worktreeVersion,
} from "../../../shared/lib/gitCheckouts";
import { isEqualOrInside, parentPath, pathKey } from "../../../shared/lib/paths";
import { isBlankSession } from "../../projects/model/projectReturn";
import { newSession, sessionWorkCwd, type Session } from "../../sessions/model/session";

export type Worktree = {
  path: string;
  branch: string | null;
  head: string;
  isMain: boolean;
  locked: boolean;
  prunable: boolean;
  missing: boolean;
  dirty: boolean | null;
  unpushed: number | null;
  sessionIds: string[];
};
export type Worktrees = { worktrees: Worktree[]; defaultRoot: string };

/** dirty and unpushed are null unless status is requested. */
export async function listWorktrees(cwd: string, status?: "own" | "all") {
  const version = worktreeVersion();
  const result = await invokeWorkspace<Worktrees>(
    "git_worktrees",
    status ? { cwd, status } : { cwd },
  );
  if (result?.worktrees) rememberWorktrees(result.worktrees, version);
  return result;
}

export async function createWorktree(
  cwd: string,
  branch: string,
  base: string,
  existing: boolean,
) {
  const tree = await invoke<Worktree>("git_worktree_create", {
    cwd,
    branch,
    base,
    existing,
  });
  recordWorktreeChange(tree.path, "created");
  notifyGitChanged();
  return tree;
}

export async function createOrchestrationWorktree(
  cwd: string,
  branch: string,
) {
  const tree = await invoke<Worktree>("git_orchestration_worktree_create", {
    cwd,
    branch,
  });
  recordWorktreeChange(tree.path, "created");
  notifyGitChanged();
  return tree;
}

export async function renameWorktreeBranch(
  cwd: string,
  path: string,
  branch: string,
) {
  const tree = await invoke<Worktree>("git_worktree_rename_branch", {
    cwd,
    path,
    branch,
  });
  notifyGitChanged();
  return tree;
}

export function temporaryWorktreeBranchName(
  id: string = crypto.randomUUID(),
): string {
  const token = id
    .replace(/[^a-zA-Z0-9]/g, "")
    .slice(0, 8)
    .toLowerCase();
  return `mc/${token || Date.now().toString(36)}`;
}

export function orchestrationWorktreeBranchName(id: string): string {
  const token = id.replace(/[^a-zA-Z0-9]/g, "").slice(0, 12).toLowerCase();
  return `mc/orch-${token || Date.now().toString(36)}`;
}

export function namedWorktreeBranch(fragment: string): string | null {
  const clean = fragment
    .trim()
    .replace(/^(?:mc|monocode)\/+/, "")
    .replace(/^\/+|\/+$/g, "");
  return clean ? `mc/${clean}` : null;
}

export async function removeWorktree(
  cwd: string,
  path: string,
  force = false,
  keepSessions = false,
) {
  const result = await invoke<{ sessionIds: string[]; projectCwd: string }>(
    "git_worktree_remove",
    { cwd, path, force, keepSessions },
  );
  recordWorktreeChange(path, "removed");
  notifyGitChanged();
  return result;
}

export async function removeOrchestrationWorktree(
  cwd: string,
  path: string,
) {
  const result = await invoke<{ sessionIds: string[]; projectCwd: string }>(
    "git_orchestration_worktree_remove",
    { cwd, path },
  );
  recordWorktreeChange(path, "removed");
  notifyGitChanged();
  return result;
}

export async function removeOrchestrationBranch(
  cwd: string,
  branch: string,
) {
  await invoke<void>("git_orchestration_branch_remove", { cwd, branch });
  notifyGitChanged();
}

/** Read-only preflight; final removal must still recheck for new blockers. */
export const checkWorktreeRemoval: RemoveWorktree = (cwd, path, force) =>
  invoke("git_worktree_check_remove", { cwd, path, force });

/** Removed outside the app. A missing parent is more likely an unmounted volume. */
export async function worktreeDeletedExternally(path: string) {
  const [tree, parent] = await Promise.all([
    resolveProjectLocation(path),
    resolveProjectLocation(parentPath(path)),
  ]);
  return !tree && !!parent;
}

/** Chats can share a folder: a second message waits for the first restore. */
const bringingBack = new Map<string, Promise<string | null>>();
/** Chats restarted since a folder came back. Others may still sit in the deleted one. */
const restartedSince = new Map<string, Set<string>>();

/**
 * Put a chat's worktree back at the same path when something outside the app
 * deleted the folder but left its branch, so the chat keeps its conversation.
 * Returns the branch, or null when there is nothing to bring back.
 */
export async function bringBackWorktree(
  session: Pick<
    Session,
    | "id"
    | "cwd"
    | "worktreeCwd"
    | "worktreeRemoved"
    | "branch"
    | "orchestrationLeadId"
  >,
  /** An idle agent still sits in the deleted folder and has to restart. */
  stopAgent: () => Promise<void>,
): Promise<string | null> {
  const { cwd, worktreeCwd } = session;
  // A worker's folder also held its lead's uncommitted files, which are gone.
  if (!worktreeCwd || session.worktreeRemoved || session.orchestrationLeadId)
    return null;
  const key = pathKey(worktreeCwd);
  let branch: string | null = null;
  // Another chat's restore can fail on its own branch, so then try this one's.
  for (let other; !branch && (other = bringingBack.get(key)); ) {
    branch = await other.catch(() => null);
  }
  if (!branch) {
    const restore = (async () => {
      if (!(await worktreeDeletedExternally(worktreeCwd))) return null;
      // The agent may have switched branches since the chat last saved one.
      const { worktrees } = await listWorktrees(cwd);
      const known = worktrees.find((tree) => pathKey(tree.path) === key);
      const branch = known ? known.branch : session.branch;
      if (!branch) return null;
      await restoreWorktree(cwd, worktreeCwd, branch, []);
      restartedSince.set(key, new Set());
      return branch;
    })().finally(() => bringingBack.delete(key));
    bringingBack.set(key, restore);
    branch = await restore;
  }
  const restarted = restartedSince.get(key);
  if (restarted && !restarted.has(session.id)) {
    await stopAgent();
    restarted.add(session.id);
  }
  return branch;
}

export function assertWorktreeFilesClosed(
  path: string,
  files: readonly FilePaneTab[],
) {
  if (
    files.some(
      (file) =>
        isEqualOrInside(file.cwd, path) ||
        (isFilesystemTab(file) && isEqualOrInside(file.path, path)),
    )
  ) {
    throw new Error(
      "Close the files and terminals open in this worktree first.",
    );
  }
}

export function worktreeSessionIds(
  tree: Worktree,
  sessions: readonly Pick<
    Session,
    "id" | "cwd" | "worktreeCwd" | "worktreeRemoved"
  >[],
) {
  const ids = new Set(tree.sessionIds);
  for (const session of sessions) {
    // Live sessions override their last saved context.
    ids.delete(session.id);
    if (
      !session.worktreeRemoved &&
      isEqualOrInside(session.worktreeCwd || session.cwd, tree.path)
    )
      ids.add(session.id);
  }
  return [...ids];
}

export const NO_BRANCH_LABEL = "No branch selected";

/** Keep the transcript and project identity while requiring a new working copy. */
export function detachSessionWorktree<T extends { cwd: string; worktreeCwd?: string }>(
  session: T,
  projectCwd: string,
  path: string,
) {
  return {
    ...session,
    cwd: isEqualOrInside(session.cwd, path) ? projectCwd : session.cwd,
    worktreeCwd: session.worktreeCwd || session.cwd,
    worktreeRemoved: true,
    branch: undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
    pendingQuestion: undefined,
    busy: false,
    queueStatus: "paused" as const,
  };
}

/** Existing working copies stay bound; removed ones can be replaced in place. */
export function sessionInWorktree(session: Session, tree: Worktree): Session {
  if (
    !session.worktreeRemoved &&
    pathKey(sessionWorkCwd(session)) === pathKey(tree.path)
  )
    return session;
  const target =
    session.worktreeRemoved && !isBlankSession(session)
      ? appendReadyHandoff(
          session,
          session.harness,
          session.harness,
          `The previous working copy was deleted. Continue this conversation in ${tree.path}. Recheck the files before making changes.\n\n${buildDeterministicHandoff(session)}`,
        )
      : isBlankSession(session)
        ? session
        : {
            ...newSession(
              session.harness,
              session.cwd,
              session.model,
              session.runtimeMode,
              session.modelSettings,
            ),
            providerAccountId: session.providerAccountId,
          };
  return {
    ...target,
    worktreeRemoved: undefined,
    worktreeCwd:
      pathKey(tree.path) === pathKey(session.cwd) ? undefined : tree.path,
    branch: tree.branch ?? undefined,
    providerSessionId: undefined,
    context: undefined,
    pendingSwitch: undefined,
  };
}

export type RemoveWorktree = (
  cwd: string,
  path: string,
  force: boolean,
  keepSessions?: boolean,
) => Promise<void | { sessionIds: string[]; projectCwd: string }>;

/**
 * The local branch a new chat worktree merges back into: the chosen base when
 * it is a local branch name, the matching local branch for a remote-tracking
 * base (`origin/develop` → `develop`), none for any other ref, else the branch
 * the project folder has checked out.
 */
export async function mergeTargetFor(
  cwd: string,
  base: string | undefined,
): Promise<string | undefined> {
  if (base && base !== "HEAD") {
    const remote = /^(?:origin|upstream)\/(.+)$/.exec(base);
    if (remote) return remote[1];
    // A tag or other ref has no branch to merge into.
    if (base.startsWith("refs/")) return undefined;
    return base;
  }
  const { worktrees } = await listWorktrees(cwd);
  const key = pathKey(cwd);
  const holder =
    worktrees
      .filter((tree) => isEqualOrInside(key, pathKey(tree.path)))
      .sort((a, b) => b.path.length - a.path.length)[0] ??
    worktrees.find((tree) => tree.isMain);
  return holder?.branch ?? undefined;
}

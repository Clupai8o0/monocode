import { pathKey } from "./paths";
import { REMOTE_PATH_PREFIX } from "./remotePaths";

export function gitPathKey(cwd: string): string {
  if (!cwd.startsWith(REMOTE_PATH_PREFIX)) return pathKey(cwd);
  const start = cwd.indexOf("/", REMOTE_PATH_PREFIX.length);
  if (start < 0) return cwd;
  // Keep the machine ID exact. Only UNC paths need both leading slashes.
  const path = cwd.slice(start);
  const key = pathKey(path.startsWith("//") ? path : path.slice(1));
  return cwd.slice(0, start) + (key.startsWith("/") ? key : `/${key}`);
}

// Use the main checkout only to replace an earlier listing. Each worktree
// has its own HEAD, even when it lives inside another checkout.
const checkouts = new Map<string, string>();
const changedAt = new Map<string, number>();
let revision = 0;

/** A listing or file lookup started before a create/remove may be stale. */
export function worktreeVersion(): number {
  return revision;
}

export function rememberGitRoot(path: string, version: number) {
  const root = gitPathKey(path);
  if ((changedAt.get(root) ?? 0) > version) return;
  if (!checkouts.has(root)) checkouts.set(root, root);
}

export function recordWorktreeChange(path: string, change: "created" | "removed") {
  const root = gitPathKey(path);
  changedAt.set(root, ++revision);
  if (change === "created") checkouts.set(root, root);
  else checkouts.delete(root);
}

export function rememberWorktrees(
  trees: readonly { path: string; missing: boolean }[],
  version: number,
) {
  if (!trees.length) return;
  // Git lists the main checkout first.
  const main = gitPathKey(trees[0].path);
  for (const [root, owner] of checkouts) {
    if (owner === main && (changedAt.get(root) ?? 0) <= version) checkouts.delete(root);
  }
  for (const tree of trees) {
    const root = gitPathKey(tree.path);
    if ((changedAt.get(root) ?? 0) > version) continue;
    if (tree.missing) checkouts.delete(root);
    else checkouts.set(root, main);
  }
}

// Keep storage reads off the tool-finish path.
const projects = { recent: new Set<string>(), pinned: new Set<string>() };

export function setGitProjectFolders(source: keyof typeof projects, paths: string[]) {
  projects[source] = new Set(paths.map(gitPathKey));
}

function checkoutRoot(key: string): string | undefined {
  // Walk from the most specific folder so nested worktrees win.
  for (let end = key.length; end > 0; end = key.lastIndexOf("/", end - 1)) {
    const folder = key.slice(0, end);
    if (checkouts.has(folder)) return folder;
  }
}

/** Only an unknown signal source can fall back to a shared project folder. */
export function sameGitCheckout(listenerCwd: string, changedCwd: string): boolean {
  const listener = gitPathKey(listenerCwd);
  const changed = gitPathKey(changedCwd);
  if (listener === changed) return true;
  const listenerRoot = checkoutRoot(listener);
  const changedRoot = checkoutRoot(changed);
  if (listenerRoot && changedRoot) return listenerRoot === changedRoot;

  const target = listener.replace(/\/?$/, "/");
  const source = changed.replace(/\/?$/, "/");
  if (target.startsWith(source) || source.startsWith(target)) return true;
  if (changedRoot) return false;
  let end = changed.lastIndexOf("/");
  while (end > 0) {
    const parent = changed.slice(0, end);
    const registered = projects.recent.has(parent) || projects.pinned.has(parent);
    if (registered && target.startsWith(`${parent}/`)) return true;
    end = changed.lastIndexOf("/", end - 1);
  }
  return false;
}

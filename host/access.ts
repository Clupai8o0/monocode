import { readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { isClientPath } from "../src/features/sync/model/projectKeys";
import type { HostStore, PhoneRight } from "./store";

type Params = Record<string, unknown>;

/** What a phone needs for each method. A method that is not here is refused,
 * so a new one stays off phones until somebody decides (access.test.ts). */
export const PHONE_NEEDS: Readonly<Record<string, "read" | PhoneRight | "never">> = {
  "environment.describe": "read",
  "projects.list": "read",
  "models.list": "read",
  "sessions.list": "read",
  "sessions.sync": "read",
  "sessions.syncChunk": "read",
  "sessions.watch": "read",
  "sessions.get": "read",
  "events.read": "read",
  "attachments.read": "read",
  "sync.get": "read",
  "devices.revokeSelf": "read",

  "commands.dispatch": "chat",
  "sessions.update": "chat",
  "attachments.upload": "chat",
  "sync.put": "chat",

  "files.read": "files",
  "files.list": "files",
  "files.index": "files",
  "files.search": "files",
  "files.searchContent": "files",
  "git.diff": "files",
  "git.fileDiff": "files",
  "git.index": "files",
  "git.branches": "files",
  "git.worktrees": "files",

  "files.create": "edit",
  "files.write": "edit",
  "git.switch": "edit",
  "git.createBranch": "edit",
  "git.worktreeCreate": "edit",
  "git.action": "edit",
  "sessions.delete": "edit",

  // The computer itself: its keys, settings, folders and terminal.
  "secrets.list": "never",
  "secrets.set": "never",
  "secrets.remove": "never",
  "secrets.check": "never",
  "accounts.list": "never",
  "settings.get": "never",
  "settings.set": "never",
  "projects.browse": "never",
  "projects.open": "never",
  "workspace.run": "never",
  "node.publish": "never",
  "node.ack": "never",
  "node.commands": "never",
};

const WHAT: Record<PhoneRight, string> = {
  chat: "send messages",
  files: "open files",
  edit: "change files",
};

/** Capabilities a phone would only be refused. */
const COMPUTER_ONLY = new Set(["accounts", "secrets", "settings", "projects.browse", "workspace.run"]);

export class NotAllowed extends Error {}

const FOLDS_CASE = process.platform === "darwin" || process.platform === "win32";

/** One spelling per folder, without a trailing slash ("/" becomes ""). */
function spelling(path: string): string {
  const plain = path.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "");
  return FOLDS_CASE ? plain.toLowerCase() : plain;
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** The real path, also for a folder that is gone but whose parent is a link. */
function real(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

/** The folder with `.git` around a path, and the repository a worktree belongs to. */
function repository(path: string): { root: string; home?: string } | undefined {
  for (let folder = path; ; folder = dirname(folder)) {
    const git = join(folder, ".git");
    try {
      const home = readFileSync(git, "utf8").match(/^gitdir: (.+)$/m)?.[1];
      return { root: folder, home: home && real(resolve(folder, home.trim())) };
    } catch (error) {
      // A folder: an ordinary repository, or a link to one kept elsewhere.
      if ((error as NodeJS.ErrnoException).code === "EISDIR") return { root: folder, home: real(git) };
    }
    if (dirname(folder) === folder) return undefined;
  }
}

/** What one phone may do and see. Made for each request, so a right or folder
 * taken away counts from the next one. It limits what the phone can ask for. An
 * agent that a phone may talk to can still read whatever this user can. */
export class PhoneAccess {
  private readonly folders: string[];
  private readonly known = new Map<string, boolean>();

  constructor(private readonly store: HostStore, private readonly rights: readonly PhoneRight[]) {
    this.folders = [join(homedir(), "Documents/projects/upwork"), ...store.hiddenFolders()]
      .flatMap((folder) => [spelling(folder), spelling(real(folder))]);
  }

  hides(path: string): boolean {
    let hidden = this.known.get(path);
    if (hidden === undefined) {
      const actual = real(path);
      const home = repository(actual)?.home;
      hidden = [path, actual, ...(home ? [home] : [])].some((place) =>
        isClientPath(place) || this.folders.some((folder) => within(spelling(place), folder)));
      this.known.set(path, hidden);
    }
    return hidden;
  }

  /** Git and search look at the whole repository, so a hidden folder anywhere in it counts. */
  private holdsHidden(path: string): boolean {
    const actual = real(path);
    const root = spelling(repository(actual)?.root ?? actual);
    return this.folders.some((folder) => within(folder, root));
  }

  /** Throws unless this phone may make the request. */
  check(method: unknown, params: Params): void {
    const need = typeof method === "string" && Object.hasOwn(PHONE_NEEDS, method) ? PHONE_NEEDS[method] : "never";
    if (need === "never" || (method === "commands.dispatch" && params.type === "retire")) {
      throw new NotAllowed("This can only be done on the computer");
    }
    if (need !== "read" && !this.rights.includes(need)) {
      throw new NotAllowed(`This phone is not allowed to ${WHAT[need]}`);
    }
    if ((method === "sync.get" || method === "sync.put") && !/^learn-/.test(String(params.name))) {
      throw new NotAllowed("This can only be done on the computer");
    }
    const { projectId, sessionId } = params;
    // The methods turn these into text, so a list with one id would slip past
    // the checks below.
    for (const value of [projectId, sessionId, params.cwd, params.worktreeCwd]) {
      if (value != null && typeof value !== "string") throw new Error("Invalid request");
    }
    // Another machine's projects arrive without its client folders (node-mirror.ts).
    if (typeof projectId === "string" && !projectId.startsWith("node:")) {
      const { cwd } = this.store.project(projectId);
      if (this.hides(cwd)) throw new Error("Project is not registered on this machine");
      if (/^(?:files|git)\./.test(String(method)) && this.holdsHidden(cwd)) {
        throw new NotAllowed("This project has a hidden folder in it, so its files stay on the computer");
      }
    }
    if (typeof sessionId === "string" && this.hidesSession(sessionId)) {
      throw new Error("Session not found on this machine");
    }
    if ([params.cwd, params.worktreeCwd].some((cwd) => typeof cwd === "string" && cwd && this.hides(cwd))) {
      throw new Error("Choose an available worktree of this project");
    }
    if (method === "sessions.watch" && params.known && typeof params.known === "object") {
      for (const id of Object.keys(params.known)) {
        if (this.hidesSession(id)) throw new Error("Session not found on this machine");
      }
    }
  }

  private hidesSession(id: string): boolean {
    if (id.startsWith("node:")) return false;
    const place = this.store.sessionPlace(id);
    return !!place && place.some((cwd) => this.hides(cwd));
  }

  /** Takes out of an answer what the phone may not see. */
  trim(method: unknown, result: unknown): unknown {
    switch (method) {
      case "environment.describe": {
        const host = result as { capabilities: string[] };
        return {
          ...host,
          capabilities: host.capabilities.filter((name) => !COMPUTER_ONLY.has(name)),
          rights: this.rights,
        };
      }
      case "projects.list":
        return (result as { id: string; cwd: string }[])
          .filter((project) => project.id.startsWith("node:") || !this.hides(project.cwd));
      case "sessions.list":
        return (result as { id: string; cwd?: string }[])
          .filter((session) => session.id.startsWith("node:") || !session.cwd || !this.hides(session.cwd));
      case "git.worktrees": {
        const list = result as { worktrees: { path: string }[] };
        return { ...list, worktrees: list.worktrees.filter((tree) => !this.hides(tree.path)) };
      }
      default:
        return result;
    }
  }
}

import { readdirSync, readFileSync, realpathSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve } from "node:path";
import { isClientPath } from "../src/features/sync/model/projectKeys";
import { checkWatch } from "./session-watch";
import type { HostChats, HostDirectory, HostProject, SessionWatchResult } from "../src/features/connections/model/protocol";
import type { NodeMirror } from "./node-mirror";
import type { HostStore, PhoneRight } from "./store";

type Params = Record<string, unknown>;
/** `clients` is about what a phone sees, not about what it may do. */
type Method = Exclude<PhoneRight, "clients">;

/** What a phone needs for each method. A method that is not here is refused,
 * so a new one stays off phones until somebody decides (access.test.ts). */
export const PHONE_NEEDS: Readonly<Record<string, "read" | Method | "never">> = {
  "environment.describe": "read",
  "projects.list": "read",
  "projects.icon": "read",
  "models.list": "read",
  "sessions.list": "read",
  "sessions.sync": "read",
  "sessions.syncChunk": "read",
  "sessions.watch": "read",
  "chats.list": "read",
  "sessions.get": "read",
  "events.read": "read",
  "attachments.read": "read",
  "sync.get": "read",
  "devices.revokeSelf": "read",
  "phones.machines": "read",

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
  "git.patch": "files",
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

  "projects.browse": "full",
  "projects.open": "full",
  "projects.sources": "full",
  "projects.clone": "full",
  "projects.clones": "full",
  "projects.cloneStop": "full",
  "projects.create": "full",
  "terminal.open": "full",
  "terminal.list": "full",
  "terminal.read": "full",
  "terminal.write": "full",
  "terminal.resize": "full",
  "terminal.close": "full",

  // The computer itself: its keys, settings and phones.
  "secrets.list": "never",
  "secrets.set": "never",
  "secrets.remove": "never",
  "secrets.check": "never",
  "accounts.list": "never",
  "settings.get": "never",
  "settings.set": "never",
  "workspace.run": "never",
  "node.publish": "never",
  "node.ack": "never",
  "node.commands": "never",
  "phones.get": "never",
  "phones.setup": "never",
  "phones.code": "never",
  "phones.used": "never",
  "phones.offer": "never",
  "phones.checked": "never",
  "phones.removed": "never",
  "phones.cancel": "never",
  "phones.remove": "never",
  "phones.allow": "never",
  "phones.hide": "never",
};

const WHAT: Record<Method, string> = {
  chat: "send messages",
  files: "open files",
  edit: "change files",
  full: "add projects or use the terminal",
};

/** Capabilities a phone would only be refused. */
const COMPUTER_ONLY = new Set(["accounts", "secrets", "settings", "workspace.run", "phones"]);
/** And these unless it has full control. */
const FULL_ONLY = new Set(["projects.browse", "projects.clone", "terminal"]);
/** Also the answer for a hidden one, so guessing doesn't show where those are. */
const NO_FOLDER = "Folder not found on this machine";

export class NotAllowed extends Error {}

/** As long as the engine takes a folder. Looking up a longer one takes very long. */
const MAX_PATH = 4096;
/** A Mac also takes the disk's number for a folder. Its path then says nothing about where it is. */
const BY_NUMBER = /^\/+\.vol(?:\/|$)/i;
const FOLDS_CASE = process.platform === "darwin" || process.platform === "win32";

/** One spelling per folder, without a trailing slash ("/" becomes ""). */
function spelling(path: string): string {
  const plain = path.normalize("NFC").replace(/\\/g, "/").replace(/\/+$/, "");
  return FOLDS_CASE ? plain.toLowerCase() : plain;
}

function within(path: string, folder: string): boolean {
  return path === folder || path.startsWith(`${folder}/`);
}

/** A window may share a folder the way a shell writes it. */
export function fromHome(path: string): string {
  return path.replace(/^~(?=\/|$)/, homedir());
}

/** Where the client projects are. A phone only sees them when the person says so at the computer. */
export function clientFolder(): string {
  return join(homedir(), "Documents/projects/upwork");
}

/** The disk's own number for a file or folder: the same one however its path is written. */
function identity(path: string): string | undefined {
  try {
    const { dev, ino } = statSync(path, { bigint: true });
    return `${dev}:${ino}`;
  } catch {
    return undefined;
  }
}

/** The real path, also for a folder that is gone but whose parent is a link. */
export function real(path: string): string {
  try {
    const actual = realpathSync.native(path);
    // A Mac shows the same folders here a second time, and not as a link.
    const plain = process.platform === "darwin" && actual.replace(/^\/System\/Volumes\/Data(?=\/)/i, "");
    return plain && plain !== actual && identity(plain) === identity(actual) ? plain : actual;
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(real(parent), basename(path));
  }
}

type Checkout = {
  root: string;
  /** Where git keeps this checkout's own files. */
  home?: string;
  /** The same for every checkout of one repository. */
  shared?: string;
};

/** The checkout a path is in: the folder with `.git` around it. */
export function checkout(path: string): Checkout | undefined {
  for (let folder = path; ; folder = dirname(folder)) {
    const git = join(folder, ".git");
    try {
      const link = readFileSync(git, "utf8").match(/^gitdir: (.+)$/m)?.[1];
      if (!link) return { root: folder };
      const home = real(resolve(folder, link.trim()));
      return { root: folder, home, shared: sharedBy(home) };
    } catch (error) {
      // A folder: an ordinary repository, or a link to one kept elsewhere.
      if ((error as NodeJS.ErrnoException).code === "EISDIR") {
        const home = real(git);
        return { root: folder, home, shared: home };
      }
    }
    if (dirname(folder) === folder) return undefined;
  }
}

/** A worktree's own folder says where the repository's is. */
function sharedBy(home: string): string {
  try {
    return real(resolve(home, readFileSync(join(home, "commondir"), "utf8").trim()));
  } catch {
    return home;
  }
}

/** "owner/name" of the repository a checkout was copied from, as a person reads it: a space, not "%20". */
function originOf(shared: string): string[] | undefined {
  try {
    const section = readFileSync(join(shared, "config"), "utf8").match(/^\[remote "origin"\]\r?\n((?:[^[].*\n?)*)/m)?.[1];
    // git puts quotes around an address with a "#" or ";" in it.
    const url = section?.match(/^\s*url\s*=\s*("[^"\n]*"|[^\n#;]*)/mi)?.[1].replaceAll('"', "").trim() ?? "";
    if (/^[a-z]:[\\/]/i.test(url)) return undefined;
    const path = url.match(/^[a-z+]+:\/\/[^/]+\/([^?#]+)/i)?.[1]
      ?? url.match(/^(?:[^/:@]+@)?(?:\[[^\]]*\]|[^/:]+):(?!\/\/)(.+)$/)?.[1] ?? "";
    const names = repoNames(decodeURIComponent(path).replace(/\/+$/, "").replace(/\.git$/i, ""));
    return names[0] ? names : undefined;
  } catch {
    return undefined;
  }
}

/** "owner/name" in one spelling. Azure puts a "_git" between them in a web address, and can leave the owner out when it
 * is called the same. The address alone doesn't tell whether it did, so both readings are given. */
function repoNames(path: string): string[] {
  const parts = path.normalize("NFC").toLowerCase().split("/").filter(Boolean);
  const [owner, between, name] = [parts.at(-3), parts.at(-2), parts.at(-1)];
  if (between !== "_git") return [parts.slice(-2).join("/")];
  return [`${name}/${name}`, ...(owner ? [`${owner}/${name}`] : [])];
}

/** What one phone may do and see. Made for each request, so a right or folder
 * taken away counts from the next one. It limits what the phone can ask for. An
 * agent that a phone may talk to can still read whatever this user can. */
export class PhoneAccess {
  private readonly clients: boolean;
  private readonly folders: string[];
  private readonly roots: string[];
  /** Hidden folders inside a repository. Every checkout of it has the same one. */
  private readonly parts: { shared: string; inside: string }[] = [];
  /** The hidden folders by identity, for a path that leads to one in a way not thought of here. */
  private readonly identities = new Set<string>();
  private readonly known = new Map<string, boolean>();
  private readonly seen = new Map<string, boolean>();

  constructor(
    private readonly store: HostStore,
    private readonly nodes: Pick<NodeMirror, "folders" | "windowSummaries" | "lookFor">,
    private readonly rights: readonly PhoneRight[],
  ) {
    this.clients = rights.includes("clients");
    this.roots = [...(this.clients ? [] : [clientFolder()]), ...store.hiddenFolders()];
    this.folders = this.roots.flatMap((folder) => {
      const actual = real(folder);
      const own = identity(actual);
      if (own) this.identities.add(own);
      const around = checkout(actual);
      const inside = around && spelling(relative(around.root, actual));
      if (around?.shared && inside) this.parts.push({ shared: around.shared, inside });
      return [spelling(folder), spelling(actual)];
    });
  }

  hides(folder: string): boolean {
    let hidden = this.known.get(folder);
    if (hidden === undefined) {
      const path = fromHome(folder);
      const actual = real(path);
      const around = checkout(actual);
      const inside = around && spelling(relative(around.root, actual));
      hidden = [path, actual, ...(around?.home ? [around.home] : [])].some((place) =>
        this.isClient(place) || BY_NUMBER.test(place) || this.leadsToHidden(place) ||
        this.folders.some((hiding) => within(spelling(place), hiding))) ||
        this.parts.some((part) => part.shared === around?.shared && within(inside!, part.inside)) ||
        // ".." after a link leads elsewhere for the disk than for whoever only reads the text.
        (isAbsolute(path) && resolve(path) !== path && this.hides(resolve(path)));
      this.known.set(folder, hidden);
    }
    return hidden;
  }

  private isClient(path: string): boolean {
    return !this.clients && isClientPath(path);
  }

  /** Whether this or a folder around it is a hidden one, whatever its path says. */
  private leadsToHidden(path: string): boolean {
    let leads = this.seen.get(path);
    if (leads === undefined) {
      const own = identity(path);
      const parent = dirname(path);
      leads = (own !== undefined && this.identities.has(own)) || (parent !== path && this.leadsToHidden(parent));
      this.seen.set(path, leads);
    }
    return leads;
  }

  /** Whether a repository, by its path on its server, is one of those kept in a hidden folder. */
  hidesRepo(name: string): boolean {
    return this.isClient(`/${name}`)
      || repoNames(name).some((path) => this.repos().has(path) || this.repos().has(path.split("/").at(-1)!));
  }

  private hiddenRepos?: Set<string>;

  /** "owner/name" of each checkout in a hidden folder, up to two folders deep, or its folder's name without a remote. */
  private repos(): Set<string> {
    if (this.hiddenRepos) return this.hiddenRepos;
    const found = this.hiddenRepos = new Set<string>();
    const look = (folder: string, depth: number) => {
      const own = checkout(folder);
      if (own?.root === folder && own.shared) {
        for (const name of originOf(own.shared) ?? repoNames(basename(folder))) found.add(name);
        return;
      }
      if (!depth) return;
      try {
        for (const entry of readdirSync(folder, { withFileTypes: true })) {
          if (entry.isDirectory()) look(join(folder, entry.name), depth - 1);
        }
      } catch {
        // Gone, or not a folder.
      }
    };
    for (const root of this.roots) look(real(root), 2);
    return found;
  }

  /** Git and search look at the whole repository, so a hidden folder anywhere in it counts. */
  private holdsHidden(path: string): boolean {
    const actual = real(path);
    const around = checkout(actual);
    const root = spelling(around?.root ?? actual);
    return this.folders.some((folder) => within(folder, root)) ||
      this.parts.some((part) => part.shared === around?.shared);
  }

  /** Throws unless this phone may make the request, and returns what to ask the
   * engine. A hidden chat or project gets the answer one that isn't there gets. */
  check(method: unknown, asked: Params): Params {
    let params = asked;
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
    for (const value of [projectId, sessionId, params.cwd, params.worktreeCwd, params.path, params.folder]) {
      if (value != null && (typeof value !== "string" || value.length > MAX_PATH)) throw new Error("Invalid request");
    }
    const readsFolder = /^(?:files|git)\./.test(String(method));
    // Only these use a folder. Looking at another one anyway would tell which ones are hidden.
    const { cwd: folder, worktreeCwd, ...rest } = params;
    params = rest;
    if (method === "projects.open" || method === "projects.browse") {
      const place = method === "projects.open" ? folder : params.path;
      if (typeof place === "string" && this.hides(resolve(place))) throw new Error(NO_FOLDER);
      // What was checked, and not another way to write it.
      const path = typeof place === "string" ? resolve(place) : place;
      return method === "projects.open" ? { cwd: path, origin: "cli" } : { path };
    }
    if (typeof projectId === "string" && folder != null && (readsFolder || method === "terminal.open")) params.cwd = folder;
    if (typeof projectId === "string" && worktreeCwd != null && method === "commands.dispatch") params.worktreeCwd = worktreeCwd;
    const places = [params.cwd, params.worktreeCwd].filter((cwd): cwd is string => typeof cwd === "string" && !!cwd);
    let own: string | undefined;
    if (typeof projectId === "string" && projectId.startsWith("node:")) {
      if (this.nodes.folders({ projectId }).some((cwd) => this.hides(cwd))) {
        throw new Error("Project not found on this machine");
      }
    } else if (typeof projectId === "string") {
      const { cwd } = this.store.project(projectId);
      // The window's own projects are only there for a phone while it shares chats in them.
      const left = this.store.isWindowProject(projectId) && !this.nodes.windowSummaries(projectId).length;
      if (left || this.hides(cwd)) throw new Error("Project is not registered on this machine");
      own = cwd;
    }
    // The project's own folder first: a guessed one must not change this answer.
    if (readsFolder && own && this.holdsHidden(own)) {
      throw new NotAllowed("This project has a hidden folder in it, so its files stay on the computer");
    }
    // The same answer as for any wrong folder, so guessing doesn't show where the hidden ones are.
    if (places.some((place) => this.hides(place) || (readsFolder && this.holdsHidden(place)))) {
      throw new Error("Choose an available worktree of this project");
    }
    if (typeof sessionId === "string" && this.hidesSession(sessionId)) {
      throw new Error(method === "sessions.syncChunk"
        ? "Session transfer expired; reload the session"
        : "Session not found on this machine");
    }
    if (method !== "sessions.watch") return params;
    const { known } = checkWatch(params);
    return {
      ...params,
      known: Object.fromEntries(Object.entries(known).flatMap(([id, revision]) => {
        if (!this.hidesSession(id)) return [[id, revision]];
        // -1 is "not there". Any other number has to come back as changed, at once.
        return revision === -1 ? [] : [[id, -2]];
      })),
    };
  }

  sees(id: string): boolean {
    return !this.hidesSession(id);
  }

  private hidesSession(id: string): boolean {
    const place = id.startsWith("node:") ? this.nodes.folders({ sessionId: id }) : this.store.sessionPlace(id);
    return !!place && place.some((cwd) => this.hides(cwd));
  }

  /** Git names other checkouts in its errors. */
  trimError(message: string): string {
    const text = spelling(message);
    return this.isClient(message) || this.folders.some((folder) => text.includes(folder))
      ? "This didn't work. The computer can show why"
      : message;
  }

  private projects<T extends HostProject>(rows: T[]): T[] {
    return rows.filter(project => !this.hides(project.cwd)).map(project => {
      const item = this.nodes.lookFor(project.id, project.cwd);
      if (!item || this.hides(item.cwd) || (item.source && this.hides(item.source))) return project;
      const { name, color, sprite, icon } = item;
      return { ...project, name: name ?? project.name, look: { color, sprite, icon } };
    });
  }

  /** Takes out of an answer what the phone may not see. */
  trim(method: unknown, result: unknown): unknown {
    switch (method) {
      case "environment.describe": {
        const host = result as { capabilities: string[] };
        return {
          ...host,
          capabilities: host.capabilities.filter((name) =>
            !COMPUTER_ONLY.has(name) && (this.rights.includes("full") || !FULL_ONLY.has(name))),
          rights: this.rights,
        };
      }
      case "projects.list":
        return this.projects(result as HostProject[]);
      case "projects.icon": {
        const { folders, data } = result as { folders?: string[]; data: string | null };
        return { data: folders?.some((folder) => this.hides(folder)) ? null : data };
      }
      case "projects.browse": {
        const list = result as HostDirectory;
        return {
          ...list,
          parent: list.parent !== null && this.hides(list.parent) ? null : list.parent,
          entries: list.entries.filter((entry) => !this.hides(entry.path)),
        };
      }
      case "projects.open":
      case "projects.clone":
      case "projects.create":
      case "terminal.open":
        // Hidden while it was being made or opened.
        if (this.hides((result as { cwd: string }).cwd)) throw new Error(NO_FOLDER);
        return result;
      case "projects.clones":
      case "projects.cloneStop":
      case "terminal.list":
        return (result as { cwd: string }[]).filter(({ cwd }) => !this.hides(cwd));
      case "sessions.list":
        return (result as { id: string; cwd?: string; worktreeCwd?: string }[]).filter((session) =>
          ![session.cwd, session.worktreeCwd].some((cwd) => cwd && this.hides(cwd)) && !this.hidesSession(session.id));
      case "sessions.watch": {
        const news = result as SessionWatchResult;
        return {
          ...news,
          changed: news.changed.map((entry) => this.hidesSession(entry.id) ? { ...entry, revision: -1 } : entry),
        };
      }
      case "chats.list": {
        const list = result as HostChats;
        const projects = this.projects(list.projects);
        const shown = new Set(projects.map((project) => project.id));
        const lost = new Set(list.chats.filter((chat) => !shown.has(chat.projectId)).map((chat) => chat.id));
        const ids = list.ids.filter((id) => !lost.has(id) && this.sees(id));
        return { ...list, projects, ids, chats: list.chats.filter((chat) => ids.includes(chat.id)) };
      }
      case "git.worktrees": {
        const list = result as { worktrees: { path: string }[] };
        return { ...list, worktrees: list.worktrees.filter((tree) => !this.hides(tree.path)) };
      }
      default:
        return result;
    }
  }
}

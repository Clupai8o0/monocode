/** Where a new project on this machine can come from: a repository copied here,
 * or an empty one. A phone asks for these, so what it sends is checked before
 * git sees it, and what it may not see is answered like what isn't there. */
import { execFile, spawn, type ChildProcess } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, lstatSync, statSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { StringDecoder } from "node:string_decoder";
import type { HostProjectClone, HostProjectSources } from "../src/features/connections/model/protocol";
import { checkout, real } from "./access";

export type SourceLimits = { hides: (folder: string) => boolean; hidesRepo: (name: string) => boolean };

const MAX_RUNNING = 3;
const MAX_FINISHED = 20;
const KEEP_FINISHED_MS = 60 * 60 * 1000;
const KEEP_REPOS_MS = 60_000;
const GH_TIMEOUT_MS = 15_000;
const STALL_MS = 5 * 60 * 1000;
const KILL_AFTER_MS = 5_000;
/** Enough of what git says to find why it failed. */
const KEEP_ERRORS = 4 * 1024;
const FOLDS_CASE = process.platform === "darwin" || process.platform === "win32";

const BAD_LINK = "Give a GitHub name like owner/project, or an https or SSH link";
const CANT_OPEN = "This machine can't open that repository. Check its name, or sign in to GitHub there";
const NO_FOLDER = "Folder not found on this machine";
const FAILED = "Copying the project failed";
const taken = (name: string) => `There is already a folder called ${name}`;

/** The engine's own variables hold keys that git and gh must not get. */
const KEPT = [
  "HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "TMPDIR", "TZ", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR",
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "GH_CONFIG_DIR", "GH_TOKEN", "GITHUB_TOKEN",
  "HTTP_PROXY", "HTTPS_PROXY", "NO_PROXY", "http_proxy", "https_proxy", "no_proxy",
];

type Link = { url: string; host: string; path: string };
type Repos = Pick<HostProjectSources, "github" | "repos">;
type Job = {
  device: string;
  info: HostProjectClone;
  child?: ChildProcess;
  /** Settles once nothing of this copy is at work. */
  over: Promise<void>;
  stopping: boolean;
  endedAt?: number;
};

/** Only the forms named here: git would also take local paths and commands. */
function link(from: unknown): Link {
  const bad = () => new Error(BAD_LINK);
  if (typeof from !== "string" || from.length > 1024 || /[\s\p{Cc}]/u.test(from)) throw bad();
  const short = from.match(/^([A-Za-z0-9_][A-Za-z0-9_.-]*)\/([A-Za-z0-9_][A-Za-z0-9_.-]*)$/);
  if (short) {
    const path = `${short[1]}/${short[2].replace(/\.git$/, "")}`;
    return { url: `https://github.com/${path}.git`, host: "github.com", path };
  }
  const host = String.raw`(\[[0-9A-Fa-f:.]+\]|[A-Za-z0-9_][A-Za-z0-9_.-]*)`;
  const user = String.raw`[A-Za-z0-9_][A-Za-z0-9_.-]*`;
  let parts: { host: string; path: string } | undefined;
  if (from.startsWith("https://")) {
    if (/^https:\/\/[^/?#]*@/.test(from)) throw new Error("Leave the password out of the link");
    const found = from.match(new RegExp(`^https://${host}(?::(\\d+))?/([^?#]+)$`));
    if (found) parts = { host: found[2] && found[2] !== "443" ? `${found[1]}:${found[2]}` : found[1], path: found[3] };
  } else if (from.startsWith("ssh://")) {
    const found = from.match(new RegExp(`^ssh://(?:${user}@)?${host}(?::(\\d+))?/([^?#]+)$`));
    if (found) parts = { host: found[2] && found[2] !== "22" ? `${found[1]}:${found[2]}` : found[1], path: found[3] };
  } else {
    // A second colon would name one of git's helper programs.
    const found = from.match(new RegExp(`^${user}@${host}:([^:].*)$`));
    if (found) parts = { host: found[1], path: found[2] };
  }
  // Some servers have names with a space. git writes it out for them.
  const path = plain(parts?.path)?.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
  // A server would find the same repository, but what is hidden from phones is looked up by its plain name.
  if (!parts || !path || path.startsWith("-") || /[%\\]/.test(path) ||
    path.split("/").some((part) => /^\.{0,2}$/.test(part))) throw bad();
  return { url: from, host: parts.host, path };
}

const plain = (path?: string) => path?.replaceAll("%20", " ");

/** One spelling for a repository, however its address is written. */
function repository(host: string, path: string): string {
  return `${host}/${plain(path)!.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "")}`.toLowerCase();
}

/** An address already on this machine may carry a user, which `link` refuses. */
function sameRepository(address: string, wanted: Link): boolean {
  const found = address.match(/^(?:https|ssh):\/\/(?:[^/@]*@)?([^/]+)\/(.+)$/)
    ?? address.match(/^[^/@:]+@([^/:]+):(.+)$/);
  if (!found) return false;
  const host = found[1].replace(address.startsWith("ssh") ? /:22$/ : /:443$/, "");
  return repository(host, found[2]) === repository(wanted.host, wanted.path);
}

function place(folder: unknown, limits: SourceLimits): string {
  if (typeof folder !== "string" || !isAbsolute(folder) || folder.includes("\0")) throw new Error(NO_FOLDER);
  const path = resolve(folder);
  let there = false;
  try {
    there = statSync(path).isDirectory();
  } catch {
    // Not there.
  }
  if (!there || limits.hides(path)) throw new Error(NO_FOLDER);
  return real(path);
}

function folderName(name: unknown): string {
  if (typeof name !== "string" || !/^[\p{L}\p{N}_][\p{L}\p{N}_. -]{0,99}$/u.test(name) || /[. ]$/.test(name)) {
    throw new Error("Choose another folder name");
  }
  return name;
}

/** A link that leads nowhere still takes the name. */
function occupied(path: string): boolean {
  try {
    lstatSync(path);
    return true;
  } catch {
    return false;
  }
}

const samePlace = (a: string, b: string) => FOLDS_CASE ? a.toLowerCase() === b.toLowerCase() : a === b;

/** The order matters: ssh adds "correct access rights" to failures that have other causes. */
function reason(said: string): string {
  if (/No space left/i.test(said)) return "This machine's disk is full";
  if (/Host key verification failed/i.test(said)) {
    return "This machine doesn't know that server yet. Connect to it once in a terminal there";
  }
  const unreachable = "This machine couldn't reach that server";
  if (/Could not resolve host|Connection (timed out|refused)|Network is unreachable/i.test(said)) return unreachable;
  if (/repository .*not found|does not exist|could not read Username|Authentication failed|Permission denied|access denied|correct access rights|returned error: 40[134]/i.test(said)) {
    return CANT_OPEN;
  }
  if (/unable to access/i.test(said)) return unreachable;
  const fatal = said.split(/[\r\n]+/).filter((line) => line.startsWith("fatal: ")).pop();
  return fatal?.slice("fatal: ".length).replace(/\/\/[^/\s'"]*@/g, "//") || FAILED;
}

/** Ends git and what it started, and waits until they are gone. */
async function endGroup(pid: number): Promise<void> {
  const signal = (name: NodeJS.Signals | 0) => {
    try {
      process.kill(-pid, name);
      return true;
    } catch {
      return false;
    }
  };
  if (!signal("SIGTERM")) return;
  const started = Date.now();
  let forced = false;
  while (signal(0) && Date.now() - started < 2 * KILL_AFTER_MS) {
    if (!forced && Date.now() - started >= KILL_AFTER_MS) {
      forced = true;
      signal("SIGKILL");
    }
    await new Promise((done) => setTimeout(done, 20));
  }
}

export class ProjectSources {
  private readonly jobs = new Map<string, Job>();
  private listed?: { at: number; answer: Repos };
  private listing?: Promise<Repos>;
  /** Set when the engine takes no more work: no copy or new project starts from then on. */
  closed = false;

  constructor(
    private readonly open: (cwd: string) => Promise<{ id: string }>,
    private readonly options: { env?: () => NodeJS.ProcessEnv; stallMs?: number } = {},
  ) {}

  /** New projects being made and found folders being opened. Short, and counted like a copy. */
  private making = 0;

  /** Copies that still run, and projects being made. An update would cut them off. */
  get runningCount(): number {
    return this.running().length + this.making;
  }

  private async counted<T>(action: () => Promise<T>): Promise<T> {
    this.making++;
    try {
      return await action();
    } finally {
      this.making--;
    }
  }

  /** `limitsNow` is asked after the wait for GitHub, because they can change meanwhile. */
  async sources(projects: readonly string[], limitsNow: () => SourceLimits): Promise<HostProjectSources> {
    const { github, repos } = await this.repos();
    const limits = limitsNow();
    return {
      folder: this.usualFolder(projects, limits),
      github,
      repos: repos.filter((repo) => !limits.hidesRepo(repo.name)),
    };
  }

  async clone(
    device: string,
    asked: { from: unknown; folder: unknown; name?: unknown },
    limits: SourceLimits,
  ): Promise<HostProjectClone> {
    if (this.closed) throw new Error("Host is stopping");
    const from = link(asked.from);
    const folder = place(asked.folder, limits);
    const parts = from.path.split("/");
    const name = folderName(asked.name ?? parts[parts.length - 1]);
    const dest = join(folder, name);
    if (limits.hides(dest)) throw new Error(taken(name));
    const hidden = limits.hidesRepo(from.path);
    const running = this.running();
    if (running.some((job) => samePlace(job.info.cwd, dest))) throw new Error("This one is being copied already");
    const job: Job = {
      device, info: { id: randomUUID(), name, cwd: dest, state: "running" }, over: Promise.resolve(), stopping: false,
    };
    if (occupied(dest)) {
      return this.counted(async () => {
        if (!await this.holds(dest, from)) throw new Error(taken(name));
        if (hidden) throw new Error(CANT_OPEN);
        const { id: projectId } = await this.open(dest);
        Object.assign(job.info, { state: "done", projectId });
        job.endedAt = Date.now();
        this.jobs.set(job.info.id, job);
        return { ...job.info };
      });
    }
    if (running.length >= MAX_RUNNING) throw new Error("Three projects are being copied already. Wait for one");
    if (hidden) throw new Error(CANT_OPEN);
    // Set before anything is waited for, so two askers can't both get in.
    this.jobs.set(job.info.id, job);
    const answer = { ...job.info };
    job.over = this.copy(job, from).catch(() => this.finish(job, FAILED));
    return answer;
  }

  clones(device: string): HostProjectClone[] {
    this.prune();
    return [...this.jobs.values()].filter((job) => job.device === device && !job.stopping)
      .reverse().map((job) => ({ ...job.info }));
  }

  copying(id: string): boolean {
    return this.jobs.has(id);
  }

  async stop(device: string, id: unknown): Promise<void> {
    this.prune();
    const job = typeof id === "string" ? this.jobs.get(id) : undefined;
    if (!job || job.device !== device || job.stopping) throw new Error("This copy is already gone");
    await this.drop(job);
  }

  /** Those with a copy here. */
  devices(): string[] {
    return [...this.jobs.values()].map((job) => job.device);
  }

  /** All of one device, or every one when the engine stops. */
  async stopAll(device?: string): Promise<void> {
    await Promise.all([...this.jobs.values()].filter((job) => device === undefined || job.device === device)
      .map((job) => this.drop(job)));
  }

  async create(asked: { folder: unknown; name: unknown }, limits: SourceLimits): Promise<{ id: string }> {
    if (this.closed) throw new Error("Host is stopping");
    const folder = place(asked.folder, limits);
    const name = folderName(asked.name);
    const dest = join(folder, name);
    if (limits.hides(dest)) throw new Error(taken(name));
    return this.counted(async () => {
      try {
        await mkdir(dest);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "EEXIST") throw new Error(taken(name));
        throw new Error("Couldn't make the project");
      }
      const made = await this.run("git", ["init", "-q", "-b", "main"], dest);
      if (made.error) {
        await rm(dest, { recursive: true, force: true });
        throw new Error("Couldn't make the project");
      }
      return this.open(dest);
    });
  }

  private env(): NodeJS.ProcessEnv {
    const from = this.options.env?.() ?? process.env;
    return {
      ...Object.fromEntries(KEPT.flatMap((name) => from[name] ? [[name, from[name]]] : [])),
      // Nobody is there to answer a question, and git's messages have to be read.
      GIT_TERMINAL_PROMPT: "0", GIT_ALLOW_PROTOCOL: "https:ssh", SSH_ASKPASS_REQUIRE: "never",
      GH_PROMPT_DISABLED: "1", LC_ALL: "C",
    };
  }

  private run(command: string, args: string[], cwd?: string) {
    return new Promise<{ error: (Error & { code?: unknown }) | null; out: string }>((done) => {
      execFile(command, args, { cwd, env: this.env(), timeout: GH_TIMEOUT_MS, maxBuffer: 8 * 1024 * 1024 },
        (error, out) => done({ error, out }));
    });
  }

  private usualFolder(projects: readonly string[], limits: SourceLimits): string {
    const counts = new Map<string, number>();
    for (const project of projects) {
      if (limits.hides(project)) continue;
      const actual = real(project);
      const around = checkout(actual);
      if (around?.root !== actual || around.home !== around.shared) continue;
      const parent = dirname(actual);
      if (!limits.hides(parent)) counts.set(parent, (counts.get(parent) ?? 0) + 1);
    }
    let most: [string, number] | undefined;
    for (const entry of counts) if (!most || entry[1] > most[1]) most = entry;
    if (most) return most[0];
    const home = homedir();
    return [join(home, "Documents/projects"), join(home, "projects")]
      .find((folder) => existsSync(folder) && !limits.hides(folder)) ?? home;
  }

  private repos(): Promise<Repos> {
    if (this.listed && Date.now() - this.listed.at < KEEP_REPOS_MS) return Promise.resolve(this.listed.answer);
    this.listing ??= this.askRepos().finally(() => {
      this.listing = undefined;
    });
    return this.listing;
  }

  private async askRepos(): Promise<Repos> {
    const { error, out } = await this.run("gh",
      ["repo", "list", "--limit", "200", "--json", "nameWithOwner,description,isPrivate,pushedAt"]);
    if (error) {
      const github = error.code === "ENOENT" ? "missing" : error.code === 4 ? "signedOut" : "failed";
      return { github, repos: [] };
    }
    try {
      const found = JSON.parse(out) as { nameWithOwner: string; description?: string; isPrivate: boolean; pushedAt?: string }[];
      const repos = found.map(({ nameWithOwner, description, isPrivate, pushedAt }) => ({
        name: nameWithOwner,
        ...(description ? { description } : {}),
        private: isPrivate,
        ...(pushedAt ? { pushedAt } : {}),
      })).sort((a, b) => (b.pushedAt ?? "").localeCompare(a.pushedAt ?? ""));
      const answer: Repos = { github: "ready", repos };
      this.listed = { at: Date.now(), answer };
      return answer;
    } catch {
      return { github: "failed", repos: [] };
    }
  }

  /** Whether the folder is already a whole copy of this repository. */
  private async holds(dest: string, wanted: Link): Promise<boolean> {
    // Without its own `.git`, git would answer for a repository around it.
    if (!existsSync(join(dest, ".git"))) return false;
    const { error, out } = await this.run("git", ["config", "--get", "remote.origin.url"], dest);
    if (error || !sameRepository(out.trim(), wanted)) return false;
    // Git writes the address first and the list of files last, so a copy that broke off has no such list.
    const head = await this.run("git", ["rev-parse", "--verify", "--quiet", "HEAD"], dest);
    const files = await this.run("git", ["rev-parse", "--git-path", "index"], dest);
    return !head.error && !files.error && existsSync(resolve(dest, files.out.trim()));
  }

  private async copy(job: Job, from: Link): Promise<void> {
    const helper: string[] = [];
    if (from.url.startsWith("https://") && from.host.toLowerCase() === "github.com") {
      // Only whether it is signed in: its output is thrown away.
      const { error } = await this.run("gh", ["auth", "status", "--hostname", "github.com"]);
      if (!error) {
        const key = "credential.https://github.com.helper";
        helper.push("-c", `${key}=`, "-c", `${key}=!gh auth git-credential`);
      }
    }
    if (job.stopping) return;
    const { cwd: dest, name } = job.info;
    // What was made since it was asked for is not ours to remove.
    if (occupied(dest)) return this.finish(job, taken(name));

    const child = spawn("git", ["clone", ...helper, "--progress", "--", from.url, dest],
      { env: this.env(), stdio: ["ignore", "ignore", "pipe"], detached: true });
    job.child = child;
    let said = "";
    let stalled: Promise<void> | undefined;
    const stall = () => {
      if (child.pid) stalled = endGroup(child.pid);
    };
    let timer = setTimeout(stall, this.options.stallMs ?? STALL_MS);
    const decoder = new StringDecoder("utf8");
    child.stderr!.on("data", (bytes: Buffer) => {
      if (!stalled) {
        clearTimeout(timer);
        timer = setTimeout(stall, this.options.stallMs ?? STALL_MS);
      }
      said = (said + decoder.write(bytes)).slice(-KEEP_ERRORS);
      // One bit can hold several counts, and the number must never go back.
      for (const [, percent] of said.matchAll(/Receiving objects:\s+(\d+)%/g)) {
        job.info.percent = Math.max(job.info.percent ?? 0, Math.min(100, Number(percent)));
      }
    });
    const code = await new Promise<number | null>((done) => {
      let drain: NodeJS.Timeout | undefined;
      child.once("error", () => done(null));
      // Something left running by git or ssh may hold the pipe open.
      child.once("exit", () => {
        drain = setTimeout(() => child.stderr!.destroy(), 1_000);
      });
      child.once("close", (status) => {
        clearTimeout(drain);
        done(status);
      });
    });
    clearTimeout(timer);
    await stalled;
    // Git removes a copy that failed itself, unless it was killed or only the files are missing. A folder that
    // someone else made just before is not ours.
    const broken = code === null ? child.pid !== undefined : /checkout failed/.test(said);
    if (((code !== 0 && stalled) || job.stopping || broken) && !/already exists and is not an empty/.test(said)) {
      await rm(dest, { recursive: true, force: true });
    }
    if (job.stopping) return;
    if (code !== 0) return this.finish(job, stalled ? "The server stopped answering" : reason(said));
    job.info.projectId = (await this.open(dest)).id;
    this.finish(job);
  }

  private finish(job: Job, error?: string): void {
    job.info.state = error ? "failed" : "done";
    if (error) job.info.error = error;
    job.endedAt = Date.now();
    this.prune();
  }

  /** A running copy stays counted until it is really gone. */
  private async drop(job: Job): Promise<void> {
    job.stopping = true;
    if (job.info.state === "running") {
      if (job.child?.pid && job.child.exitCode === null && job.child.signalCode === null) await endGroup(job.child.pid);
      await job.over;
    }
    this.jobs.delete(job.info.id);
  }

  private running(): Job[] {
    return [...this.jobs.values()].filter((job) => job.info.state === "running");
  }

  private prune(): void {
    const kept = new Map<string, number>();
    for (const job of [...this.jobs.values()].reverse()) {
      if (job.endedAt === undefined) continue;
      const count = (kept.get(job.device) ?? 0) + 1;
      kept.set(job.device, count);
      if (count > MAX_FINISHED || Date.now() - job.endedAt > KEEP_FINISHED_MS) this.jobs.delete(job.info.id);
    }
  }
}

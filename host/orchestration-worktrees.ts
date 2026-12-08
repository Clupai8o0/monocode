import { execFile, spawn } from "node:child_process";
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, realpath } from "node:fs/promises";
import { realpathSync } from "node:fs";
import { join, posix, relative } from "node:path";
import { promisify } from "node:util";
import type { OrchestrationRun, OrchestrationTask, WorkerPreparation } from "../src/features/orchestration/model/orchestration";
import { orchestrationCheckoutCwd, workspaceIdentity } from "../src/features/orchestration/model/orchestrationState";
import { createHostWorkerWorktree, hostWorktrees, hostWorktreeHead } from "./git-worktrees";
import { atomicPrivateWrite, safeId } from "./orchestration-storage";
import { withoutControlEnv } from "./orchestration-verify";

const exec = promisify(execFile);
// A worker can set git filters or an fsmonitor; they never get the engine's tokens.
const options = (cwd: string) => ({ cwd, env: withoutControlEnv(process.env), timeout: 10_000, maxBuffer: 64 * 1024 * 1024 });

function reviewDiff(cwd: string, args: string[], env: NodeJS.ProcessEnv): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", args, { cwd, env, stdio: ["ignore", "pipe", "pipe"], timeout: 10_000, windowsHide: true });
    let diff = "";
    let errors = "";
    child.stdout.setEncoding("utf8").on("data", (chunk: string) => {
      if (diff.length < 120_001) {
        diff = (diff + chunk).slice(0, 120_001);
      }
    });
    child.stderr.setEncoding("utf8").on("data", (chunk: string) => { errors = (errors + chunk).slice(-8000); });
    child.on("error", reject);
    child.on("close", (code) => code === 0 ? resolve(diff) : reject(new Error(`Could not read task diff: ${errors || `git exited ${code}`}`)));
  });
}

async function fileState(path: string): Promise<string | Buffer | null> {
  try {
    const stat = await lstat(path);
    if (stat.isSymbolicLink()) {
      return `link:${await readlink(path)}`;
    }
    if (!stat.isFile()) {
      throw new Error(`Cannot integrate non-file ${path}`);
    }
    return Buffer.concat([Buffer.from(`${stat.mode & 0o111 ? "executable" : "file"}:`), await readFile(path)]);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return null;
    }
    throw error;
  }
}

function apply(cwd: string, patch: Buffer, check: boolean): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn("git", ["apply", ...(check ? ["--check"] : []), "-p1", "--binary", "--whitespace=nowarn", "-"], {
      cwd, env: withoutControlEnv(process.env), stdio: "pipe", timeout: 10_000,
    });
    let errors = "";
    child.stderr.on("data", (chunk) => { errors = (errors + String(chunk)).slice(-16_000); });
    child.stdout.resume();
    child.on("error", reject);
    child.stdin.on("error", (error) => {
      if ((error as NodeJS.ErrnoException).code !== "EPIPE") {
        reject(error);
      } // An early git exit reports its actual error through close.
    });
    child.on("close", (code) => code === 0 ? resolve() : reject(new Error(`Worker integration failed: ${errors.trim() || `git exited ${code}`}`)));
    child.stdin.end(patch);
  });
}

export class OrchestrationWorktrees {
  private readonly directory: string;
  constructor(directory: string) {
    this.directory = realpathSync(directory);
  }

  private paths(run: OrchestrationRun, task: OrchestrationTask) {
    const lead = safeId(run.leadId);
    const id = safeId(task.id);
    return {
      checkout: join(this.directory, "worktrees", lead, id),
      scratch: join(this.directory, "scratch", lead, id),
      base: join(this.directory, "orchestration", `${lead}-${id}.base`),
    };
  }

  async prepare(run: OrchestrationRun, task: OrchestrationTask): Promise<WorkerPreparation> {
    const paths = this.paths(run, task);
    const cwd = orchestrationCheckoutCwd(run);
    if (task.workspacePolicy === "shared") {
      if (!task.workspace) await atomicPrivateWrite(paths.base, await hostWorktreeHead(cwd));
      await mkdir(paths.scratch, { recursive: true, mode: 0o700 });
      return { scratchDir: paths.scratch, workspace: workspaceIdentity(run.cwd, cwd) };
    }
    const leadRoot = await realpath((await exec("git", ["rev-parse", "--show-toplevel"], options(cwd))).stdout.trim());
    const prefix = relative(leadRoot, await realpath(cwd));
    const existing = (await hostWorktrees(cwd)).worktrees.find((tree) => tree.path === paths.checkout && !tree.missing);
    if (!existing) {
      const base = await hostWorktreeHead(cwd);
      await atomicPrivateWrite(paths.base, base);
      await createHostWorkerWorktree(cwd, paths.checkout, base);
    } else {
      await readFile(paths.base, "utf8"); // Never guess a worker's original base after a crash.
    }
    await mkdir(paths.scratch, { recursive: true, mode: 0o700 });
    return {
      scratchDir: paths.scratch,
      workspace: workspaceIdentity(run.cwd, join(paths.checkout, prefix)),
    };
  }

  /** Build a private index so reviewing never stages the user's changes. */
  async diff(run: OrchestrationRun, task: OrchestrationTask): Promise<{ diff: string; files: string[] }> {
    const paths = this.paths(run, task);
    const shared = task.workspacePolicy === "shared";
    const cwd = await realpath(shared ? task.workspace?.checkoutCwd ?? orchestrationCheckoutCwd(run) : paths.checkout);
    const base = (await readFile(paths.base, "utf8")).trim();
    const files = shared ? task.touchedFiles ?? [] : ["."];
    if (!files.length) return { diff: "", files: [] };
    const temp = await mkdtemp(join(this.directory, "review-index-"));
    const opts = { ...options(cwd), env: { ...options(cwd).env, GIT_INDEX_FILE: join(temp, "index") } };
    // No worker-set hook or fsmonitor runs while the review index is built.
    const quiet = ["-c", `core.hooksPath=${join(temp, "no-hooks")}`, "-c", "core.fsmonitor=false"];
    try {
      await exec("git", [...quiet, "read-tree", base], opts);
      await exec("git", [...quiet, "--literal-pathspecs", "add", "-A", "--", ...files], opts);
      const args = [...quiet, "--literal-pathspecs", "diff", "--cached", "--no-ext-diff", "--no-textconv", "--no-renames"];
      const names = (await exec("git", [...args, "--name-only", "-z", base, "--", ...files], opts)).stdout.split("\0").filter(Boolean);
      const diff = await reviewDiff(cwd, [...args, base, "--", ...files], opts.env);
      return { diff, files: names };
    } finally {
      await rm(temp, { recursive: true, force: true });
    }
  }

  async integrate(run: OrchestrationRun, task: OrchestrationTask): Promise<{ files: string[]; alreadyApplied: number }> {
    const paths = this.paths(run, task);
    const base = (await readFile(paths.base, "utf8")).trim();
    const cwd = orchestrationCheckoutCwd(run);
    const leadRoot = await realpath((await exec("git", ["rev-parse", "--show-toplevel"], options(cwd))).stdout.trim());
    const prefix = relative(leadRoot, await realpath(cwd)).replace(/\\/g, "/");
    // Only the worker's private index is used to include untracked/binary files.
    await exec("git", ["add", "-A", "--", "."], options(paths.checkout));
    const rawNames = (await exec("git", ["diff", "--cached", "--name-only", "--no-renames", "-z", base, "--"], { ...options(paths.checkout), encoding: "buffer" })).stdout;
    const names = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(rawNames).split("\0").filter(Boolean);
    const patches: Buffer[] = [];
    let alreadyApplied = 0;
    for (const path of names) {
      const scopedPath = posix.relative(prefix || ".", path);
      if (!task.files.some((value) => {
        const scope = posix.normalize(value.replace(/\\/g, "/")).replace(/\/$/, "");
        return !scopedPath.startsWith("../") && (scope === "." || scopedPath === scope || scopedPath.startsWith(`${scope}/`));
      })) {
        throw new Error(`Worker changed a file outside its assignment: ${path}`);
      }
      const [worker, lead] = await Promise.all([fileState(join(paths.checkout, path)), fileState(join(leadRoot, path))]);
      if (Buffer.isBuffer(worker) && Buffer.isBuffer(lead) ? worker.equals(lead) : worker === lead) {
        alreadyApplied++;
        continue;
      }
      const diff = await exec("git", ["--literal-pathspecs", "diff", "--cached", "--binary", "--full-index", "--src-prefix=a/", "--dst-prefix=b/", "--no-renames", "--no-ext-diff", "--no-textconv", base, "--", path], { ...options(paths.checkout), encoding: "buffer" });
      patches.push(diff.stdout);
    }
    if (patches.length) {
      const patch = Buffer.concat(patches);
      await apply(leadRoot, patch, true);
      await apply(leadRoot, patch, false);
    }
    return { files: names.map((path) => posix.relative(prefix || ".", path)), alreadyApplied };
  }

  async cleanup(run: OrchestrationRun, task: OrchestrationTask, onlyIfUnchanged: boolean): Promise<boolean> {
    const paths = this.paths(run, task);
    const cwd = orchestrationCheckoutCwd(run);
    const exists = (await hostWorktrees(cwd)).worktrees.some((tree) => tree.path === paths.checkout && !tree.missing);
    if (exists) {
      if (onlyIfUnchanged) {
        const base = (await readFile(paths.base, "utf8")).trim();
        const changes = (await exec("git", ["status", "--porcelain", "--untracked-files=all"], options(paths.checkout))).stdout;
        const commits = (await exec("git", ["diff", "--name-only", base, "HEAD", "--"], options(paths.checkout))).stdout;
        if (changes || commits) {
          return false;
        }
      }
      await exec("git", ["worktree", "remove", "--force", "--", paths.checkout], options(cwd));
    }
    await rm(paths.scratch, { recursive: true, force: true });
    await rm(paths.base, { force: true });
    return true;
  }
}

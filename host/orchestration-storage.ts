import { randomUUID } from "node:crypto";
import { lstat, mkdir, open, readFile, realpath, rename, rm } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { Storage, OrchestrationRun } from "../src/features/orchestration/model/orchestration";
import { normalizeOrchestrationRun } from "../src/features/orchestration/model/orchestrationState";

export async function atomicPrivateWrite(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    const file = await open(temporary, "wx", 0o600);
    try {
      await file.writeFile(contents);
      await file.sync();
    } finally {
      await file.close();
    }
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true });
  }
}

export function safeId(id: string): string {
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(id)) {
    throw new Error("Invalid orchestration ID");
  }
  return id;
}

/** Canonicalize an existing ancestor and retain the suffix of a new path. */
export async function resolveWritePath(path: string): Promise<string> {
  if (!isAbsolute(path)) {
    throw new Error("Reported write paths must be absolute");
  }
  try {
    await lstat(path); // An existing dangling link must fail realpath, not become a new file.
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
      throw error;
    }
    return join(await resolveWritePath(dirname(path)), basename(path));
  }
  return realpath(path);
}

export async function resolveScopes(cwd: string, files: string[]): Promise<string[]> {
  if (files.length > 64) {
    throw new Error("At most 64 write scopes per task");
  }
  const root = await realpath(cwd);
  return Promise.all(files.map(async (file) => {
    if (!file || file.includes("\0") || isAbsolute(file) || /^[a-z]:/i.test(file) ||
      file.replace(/\\/g, "/").split("/").some((part) => part === ".." || part === ".git")) {
      throw new Error(`Invalid write scope "${file}": use a project-relative path`);
    }
    const path = await resolveWritePath(resolve(root, file));
    const suffix = relative(root, path);
    if (suffix === ".." || suffix.startsWith(`..${sep}`) || isAbsolute(suffix)) {
      throw new Error(`Invalid write scope "${file}": path escapes the checkout`);
    }
    return path;
  }));
}

export function orchestrationStorage(directory: string, cliPath?: string): Storage {
  return {
    save: (run) => atomicPrivateWrite(join(directory, "orchestration", `${safeId(run.leadId)}.json`), `${JSON.stringify(run)}\n`),
    async load(id) {
      let raw: string;
      try {
        raw = await readFile(join(directory, "orchestration", `${safeId(id)}.json`), "utf8");
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === "ENOENT") {
          return null;
        }
        throw error;
      }
      const run = JSON.parse(raw) as OrchestrationRun;
      if (!run || (run.version !== 1 && run.version !== 2) || run.leadId !== id || !Array.isArray(run.tasks)) {
        throw new Error("Unsupported orchestration history");
      }
      return normalizeOrchestrationRun(run);
    },
    async enable() {
      if (!cliPath) {
        throw new Error("Background orchestration requires serve --cli-path <path>");
      }
      return cliPath;
    },
    async disable() { /* Authorization also checks that the run still exists. */ },
    scopes: resolveScopes,
    resolvePath: resolveWritePath,
  };
}

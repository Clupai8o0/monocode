import { lstat, mkdir, readdir, realpath, rename, rm } from "node:fs/promises";
import { createReadStream, createWriteStream } from "node:fs";
import { pipeline } from "node:stream/promises";
import { randomUUID } from "node:crypto";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { accountEnv } from "./accounts";

async function checkPath(home: string, path: string): Promise<void> {
  const tail = relative(home, path);
  if (isAbsolute(tail) || tail === ".." || tail.startsWith(`..${sep}`)) {
    throw new Error("Conversation history must stay inside its account home");
  }
  let current = home;
  for (const part of tail.split(sep).filter(Boolean)) {
    current = join(current, part);
    try {
      if ((await lstat(current)).isSymbolicLink()) {
        throw new Error("Conversation history cannot pass through a symlink inside an account home");
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        return;
      }
      throw error;
    }
  }
}

async function copyPrivate(from: string, to: string, source: string, destination: string): Promise<void> {
  await checkPath(from, source);
  await checkPath(to, destination);
  await mkdir(dirname(destination), { recursive: true, mode: 0o700 });
  const temporary = `${destination}.${randomUUID()}.tmp`;
  try {
    await pipeline(createReadStream(source), createWriteStream(temporary, { flags: "wx", mode: 0o600 }));
    await rename(temporary, destination);
  } finally {
    await rm(temporary, { force: true });
  }
}

async function copyTree(from: string, to: string, source: string, destination: string): Promise<void> {
  await checkPath(from, source);
  await checkPath(to, destination);
  let entries;
  try {
    entries = await readdir(source, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return;
    }
    throw error;
  }
  for (const entry of entries) {
    if (entry.isDirectory()) {
      await copyTree(from, to, join(source, entry.name), join(destination, entry.name));
    } else if (entry.isFile()) {
      await copyPrivate(from, to, join(source, entry.name), join(destination, entry.name));
    }
  }
}

/** Mirrors the desktop's Claude account switch: copy native history, never credentials. */
export async function transferClaudeSession(directory: string, args: Record<string, unknown>): Promise<void> {
  const id = args.providerSessionId;
  if (typeof id !== "string" || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new Error("Invalid provider session ID");
  }
  const home = (id: unknown) => {
    if (id !== undefined && typeof id !== "string") {
      throw new Error("Invalid account ID");
    }
    return accountEnv(directory, "claude", id).CLAUDE_CONFIG_DIR ||
      process.env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
  };
  const fromHome = resolve(home(args.fromAccountId));
  const toHome = resolve(home(args.toAccountId));
  if (fromHome === toHome) {
    return;
  }
  await mkdir(toHome, { recursive: true, mode: 0o700 });
  // The home itself may be a symlink; history paths below it may not.
  const from = await realpath(fromHome);
  const to = await realpath(toHome);
  if (from === to) {
    return;
  }
  let projects;
  await checkPath(from, join(from, "projects"));
  try {
    projects = await readdir(join(from, "projects"), { withFileTypes: true });
  } catch (error) {
    throw new Error(`Could not find the Claude conversation to carry over: ${error instanceof Error ? error.message : String(error)}`);
  }
  const name = `${id}.jsonl`;
  for (const project of projects) {
    if (!project.isDirectory()) {
      continue;
    }
    const source = join(from, "projects", project.name);
    let transcript;
    try {
      transcript = await lstat(join(source, name));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") {
        continue;
      }
      throw error;
    }
    if (!transcript.isFile()) {
      continue;
    }
    const destination = join(to, "projects", project.name);
    await copyTree(from, to, join(source, id), join(destination, id));
    await copyTree(from, to, join(from, "file-history", id), join(to, "file-history", id));
    // Publish the transcript last, after its tool output and subagent history.
    await copyPrivate(from, to, join(source, name), join(destination, name));
    return;
  }
  throw new Error("Could not find the Claude conversation to carry over");
}

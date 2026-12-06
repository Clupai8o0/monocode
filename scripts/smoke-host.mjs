// Smoke steps that touch the machine, not the page: a temp git project, the
// `file` and `git` steps, and the loop that answers the app's requests.
//
// The app writes `host-<i>.req.json` into the proof directory and polls for
// `host-<i>.res.json`; scripts/smoke.mjs runs serveHostSteps() beside the app.
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";

const DEFAULT_TIMEOUT_MS = 5000;
const POLL_MS = 50;
const GLOB_CHARS = /[*?]/;

export function expandTemplate(text, vars) {
  return Object.entries(vars).reduce(
    (out, [name, value]) => out.replaceAll(`{{${name}}}`, value),
    text,
  );
}

/** `*` and `?` stay inside one path part; `**` crosses folders. */
export function globToRegExp(pattern) {
  let source = "";
  for (let i = 0; i < pattern.length; i += 1) {
    const char = pattern[i];
    if (char === "*" && pattern[i + 1] === "*") {
      i += 1;
      if (pattern[i + 1] === "/") {
        i += 1;
        source += "(?:.*/)?";
      } else {
        source += ".*";
      }
    } else if (char === "*") {
      source += "[^/]*";
    } else if (char === "?") {
      source += "[^/]";
    } else {
      source += char.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp(`^${source}$`);
}

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (error) {
    if (error.code === "ENOENT" || error.code === "ENOTDIR") return;
    throw error;
  }
  for (const entry of entries) {
    if (entry.name === ".git") continue;
    const full = join(dir, entry.name);
    out.push(full);
    if (entry.isDirectory()) walk(full, out);
  }
}

/** Existing paths matching `pattern`; a pattern with no glob character is itself. */
export function resolveGlob(pattern) {
  if (!GLOB_CHARS.test(pattern)) {
    return existsSync(pattern) ? [pattern] : [];
  }
  const parts = pattern.split("/");
  const firstGlob = parts.findIndex((part) => GLOB_CHARS.test(part));
  const base = parts.slice(0, firstGlob).join("/") || "/";
  const all = [];
  walk(base, all);
  const matcher = globToRegExp(pattern);
  return all.filter((path) => matcher.test(path)).sort();
}

export function parseWorktreeList(porcelain) {
  return porcelain
    .split(/\r?\n\r?\n/)
    .map((block) => block.split(/\r?\n/).find((l) => l.startsWith("worktree ")))
    .filter(Boolean)
    .map((line) => line.slice("worktree ".length));
}

function newestDir(dirs) {
  let best = null;
  let bestTime = -1;
  for (const dir of dirs) {
    const time = statSync(dir).mtimeMs;
    if (time > bestTime) {
      best = dir;
      bestTime = time;
    }
  }
  return best;
}

/** The newest non-main worktree of `project`, or throws in plain words. */
export function resolveWorktree(project) {
  const listed = spawnSync(
    "git",
    ["-C", project, "worktree", "list", "--porcelain"],
    { encoding: "utf8" },
  );
  let others = [];
  if (listed.status === 0) {
    others = parseWorktreeList(listed.stdout)
      .slice(1)
      .filter((dir) => existsSync(dir));
  }
  if (others.length === 0) {
    const sibling = join(dirname(project), `${basename(project)}-worktrees`);
    if (existsSync(sibling)) {
      others = readdirSync(sibling, { withFileTypes: true })
        .filter((entry) => entry.isDirectory())
        .map((entry) => join(sibling, entry.name));
    }
  }
  const found = newestDir(others);
  if (!found) {
    throw new Error(`no worktree found for ${project}`);
  }
  return found;
}

function gitOrThrow(cwd, args) {
  const done = spawnSync("git", args, { cwd, encoding: "utf8" });
  if (done.status !== 0) {
    throw new Error(`git ${args.join(" ")} failed: ${done.stderr.trim()}`);
  }
  return done.stdout;
}

/** Creates the temp project a script asks for and returns its real path. */
export function setupProject(spec) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), "monocode-smoke-")));
  const files = { ...(spec.files ?? {}) };
  if (spec.ignore?.length) {
    files[".gitignore"] = `${spec.ignore.join("\n")}\n`;
  }
  for (const [name, text] of Object.entries(files)) {
    const target = resolve(dir, name);
    if (target !== dir && !target.startsWith(`${dir}/`)) {
      throw new Error(`project file escapes the project folder: ${name}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
  if (spec.git) {
    const identity = ["-c", "user.name=Smoke", "-c", "user.email=smoke@local"];
    gitOrThrow(dir, ["init", "-b", "main"]);
    gitOrThrow(dir, ["add", "-A"]);
    gitOrThrow(dir, [...identity, "commit", "-m", "init"]);
  }
  return dir;
}

function fillPaths(value, project) {
  let out = expandTemplate(value, { project });
  if (out.includes("{{worktree}}")) {
    out = expandTemplate(out, { worktree: resolveWorktree(project) });
  }
  return out;
}

function checkFile(step, project) {
  const pattern = fillPaths(step.path, project);
  const matches = resolveGlob(pattern);
  if (step.missing) {
    return matches.length === 0 ? null : `${matches[0]} exists`;
  }
  if (matches.length === 0) return `${pattern} does not exist`;
  if (step.equals === undefined) return null;
  const texts = matches.map((path) => readFileSync(path, "utf8"));
  if (texts.includes(step.equals)) return null;
  return `${matches[0]} holds ${JSON.stringify(texts[0])}, wanted ${JSON.stringify(step.equals)}`;
}

function checkGit(step, project) {
  const cwd = fillPaths(step.cwd ?? "{{project}}", project);
  const done = spawnSync("git", step.args, { cwd, encoding: "utf8" });
  if (done.status !== 0) {
    return `git ${step.args.join(" ")} failed: ${done.stderr.trim()}`;
  }
  const out = done.stdout.trim();
  if (step.expect !== undefined && !out.includes(step.expect)) {
    return `git output ${JSON.stringify(out)} lacks ${JSON.stringify(step.expect)}`;
  }
  if (step.expectNot !== undefined && out.includes(step.expectNot)) {
    return `git output ${JSON.stringify(out)} holds ${JSON.stringify(step.expectNot)}`;
  }
  return null;
}

/** Writes like an agent or a terminal would: temp file + rename, or delete. */
function writeHostFile(step, project) {
  const path = fillPaths(step.path, project);
  if (step.delete) {
    rmSync(path, { force: true });
    return null;
  }
  mkdirSync(dirname(path), { recursive: true });
  const temporary = join(dirname(path), `.${basename(path)}.smoke-${process.pid}.tmp`);
  writeFileSync(temporary, step.text.repeat(step.repeat ?? 1));
  renameSync(temporary, path);
  return null;
}

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Polls the check until it passes or the timeout runs out. */
export async function runHostStep(step, { project }) {
  if (!project) {
    return { ok: false, error: "this script has no project to check" };
  }
  const timeout = Number(step.timeout) >= 0 ? Number(step.timeout) : DEFAULT_TIMEOUT_MS;
  if (step.do === "write") {
    try {
      writeHostFile(step, project);
      return { ok: true };
    } catch (error) {
      return { ok: false, error: error instanceof Error ? error.message : String(error) };
    }
  }
  const check = step.do === "file" ? checkFile : step.do === "git" ? checkGit : null;
  if (!check) return { ok: false, error: `not a host step: ${step.do}` };
  const deadline = Date.now() + timeout;
  let problem = "";
  for (;;) {
    try {
      problem = check(step, project);
    } catch (error) {
      problem = error instanceof Error ? error.message : String(error);
    }
    if (problem === null) return { ok: true };
    if (Date.now() >= deadline) return { ok: false, error: problem };
    await sleep(POLL_MS);
  }
}

function writeAtomic(path, text) {
  const temporary = join(dirname(path), `.${basename(path)}.tmp`);
  writeFileSync(temporary, text);
  renameSync(temporary, path);
}

/** Answers `host-<i>.req.json` files in outDir until stop() is called. */
export function serveHostSteps(outDir, context) {
  const handled = new Set();
  let busy = false;
  let stopped = false;
  async function tick() {
    if (busy || stopped) return;
    busy = true;
    try {
      let names = [];
      try {
        names = readdirSync(outDir);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      for (const name of names) {
        const match = /^host-([\d-]+)\.req\.json$/.exec(name);
        if (!match || handled.has(name)) continue;
        let step;
        try {
          step = JSON.parse(readFileSync(join(outDir, name), "utf8"));
        } catch {
          continue; // still being written; try again next tick
        }
        handled.add(name);
        const result = await runHostStep(step, context);
        writeAtomic(join(outDir, `host-${match[1]}.res.json`), JSON.stringify(result));
      }
    } finally {
      busy = false;
    }
  }
  const timer = setInterval(() => {
    tick().catch((error) => console.error("smoke host step failed:", error));
  }, POLL_MS);
  return {
    stop() {
      stopped = true;
      clearInterval(timer);
    },
  };
}

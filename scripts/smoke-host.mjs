// Smoke steps that touch the machine, not the page: a temp git project, the
// `file` and `git` steps, and the loop that answers the app's requests.
//
// The app writes `host-<i>.req.json` into the proof directory and polls for
// `host-<i>.res.json`; scripts/smoke.mjs runs serveHostSteps() beside the app.
import { execFile, spawnSync } from "node:child_process";
import {
  existsSync,
  lstatSync,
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
import { basename, delimiter, dirname, isAbsolute, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { runClient, redactToken } from "./mcp-client.mjs";

const DEFAULT_TIMEOUT_MS = 5000;
const POLL_MS = 50;
const GLOB_CHARS = /[*?]/;
const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const execute = promisify(execFile);

function smokeHub() {
  if (!process.env.SMOKE_HUB_JSON) return null;
  const hub = JSON.parse(process.env.SMOKE_HUB_JSON);
  if (!hub || typeof hub !== "object" || Array.isArray(hub)) {
    throw new Error("SMOKE_HUB_JSON must be an object");
  }
  return hub;
}

/** Expand string values, including nested settings and seed data, before routing. */
export function expandHub(value) {
  const hub = smokeHub();
  if (!hub) return value;
  return JSON.parse(JSON.stringify(value), (_key, entry) => {
    if (typeof entry !== "string") return entry;
    return entry.replace(/\{\{hub\.(url|phoneToken|macToken|environmentId)\}\}/g, (_, field) => {
      if (typeof hub[field] !== "string") throw new Error(`SMOKE_HUB_JSON lacks ${field}`);
      return hub[field];
    });
  });
}

function validateNodeStep(step) {
  if (typeof step.name !== "string" || !step.name.trim()) {
    throw new Error("node steps need a timing name");
  }
  if (typeof step.script !== "string" || !step.script.trim() || isAbsolute(step.script) ||
      !resolve(repoRoot, step.script).startsWith(repoRoot + sep)) {
    throw new Error("node steps need a repo-relative script path");
  }
  if (step.args !== undefined && (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string"))) {
    throw new Error("node args must be an array of strings");
  }
  if (step.env !== undefined && (!step.env || typeof step.env !== "object" || Array.isArray(step.env))) {
    throw new Error("node env must be an object");
  }
  if (step.expect !== undefined && typeof step.expect !== "string") {
    throw new Error("node expect must be a string");
  }
  for (const key of ["timeout", "until"]) {
    if (step[key] !== undefined && (!Number.isFinite(step[key]) || step[key] < 0)) {
      throw new Error(`node ${key} must be a non-negative number`);
    }
  }
}

/** The page forwards a write step. Keep the command arguments in the runner. */
function routeCommand(step, key, commands, scriptTimeout) {
  const node = step.do === "node";
  if (node) {
    validateNodeStep(step);
  } else if (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string")) {
    throw new Error("cli steps need args, an array of strings");
  }
  const path = `monocode-${step.do}-step:${key}`;
  commands.set(path, step);
  const write = { do: "write", path, delete: true };
  if (node) write.timeout = step.until || (step.timeout ?? 60_000) || scriptTimeout || 120_000;
  return write;
}

/** The page already supports file host steps; keep command routing in Node. */
export function routeMcpSteps(input) {
  const script = expandHub(input);
  const mcpSteps = new Map();
  const steps = script.steps.map((step, index) => {
    if (step.do === "cli" || step.do === "node") {
      return routeCommand(step, index, mcpSteps, script.timeoutMs);
    }
    if (step.do === "killEngine") {
      // Node kills the smoke app's background engine (chaos smokes).
      const path = `monocode-kill-engine:${index}`;
      mcpSteps.set(path, step);
      return { do: "write", path, delete: true };
    }
    if (step.do === "measure" && ["cli", "node"].includes(step.action?.do)) {
      return { ...step, action: routeCommand(step.action, `${index}.action`, mcpSteps, script.timeoutMs) };
    }
    if (step.do !== "mcp") {
      return step;
    }
    if (!Array.isArray(step.calls) || typeof step.token !== "string" || !step.token || typeof step.name !== "string" || !step.name) {
      throw new Error("mcp steps need a token, calls array and timing name");
    }
    const path = `monocode-mcp-step:${index}`;
    mcpSteps.set(path, step);
    return { do: "file", path, missing: true, timeout: step.timeout ?? 45_000 * (step.calls.length + 2) };
  });
  return { script: { ...script, steps }, mcpSteps };
}

/**
 * Runs the smoke binary as the `monocode` CLI against the smoke app's data.
 * `until` (ms): run it again every 250 ms until it passes or the time is up,
 * e.g. to wait for the engine instead of sleeping a fixed time.
 */
export async function runCliStep(step, context) {
  return runCommand(step, (left) => runCliOnce(step, context, left));
}

async function runCommand(step, runOnce, signal) {
  const until = Number(step.until) > 0 ? Date.now() + Number(step.until) : 0;
  const started = Date.now();
  for (;;) {
    // Each try only gets the time left before the deadline.
    const left = until ? Math.max(1, until - Date.now()) : undefined;
    const result = await runOnce(left);
    if (result.ok || !until || signal?.aborted || Date.now() >= until) {
      if (until && step.name) result.marks = { [step.name]: Date.now() - started };
      return result;
    }
    // Never sleep past the deadline, nor start a try after it.
    await sleep(Math.min(250, Math.max(0, until - Date.now())));
    if (signal?.aborted || Date.now() >= until) {
      if (step.name) result.marks = { [step.name]: Date.now() - started };
      return result;
    }
  }
}

/** Leave the app watchdog free to stop this child even with timeout: 0. */
async function runNodeOnce(step, left, signal) {
  const started = Date.now();
  const marks = () => ({ [step.name]: Date.now() - started });
  const failure = (reason, output) => {
    const hub = smokeHub();
    const detail = `node ${step.name}: ${reason}: ${output}`;
    const error = redactToken(redactToken(detail, hub?.phoneToken), hub?.macToken);
    return { ok: false, marks: marks(), error: error.slice(0, 500) };
  };
  try {
    const script = realpathSync(resolve(repoRoot, step.script));
    if (!script.startsWith(repoRoot + sep)) return failure("script outside repo", step.script);
    const { stdout } = await execute(process.execPath, [script, ...(step.args ?? [])], {
      cwd: repoRoot,
      env: { ...process.env, ...step.env },
      timeout: cliTimeout(step.timeout, left),
      killSignal: "SIGKILL",
      signal,
    });
    if (step.expect !== undefined && !stdout.includes(step.expect)) {
      return failure(`stdout lacks ${JSON.stringify(step.expect)}`, stdout);
    }
    return { ok: true, marks: marks() };
  } catch (error) {
    const reason = signal?.aborted ? "aborted" : error.killed ? "timed out" : `exit ${error.code ?? error.signal}`;
    return failure(reason, `${error.stderr ?? ""}${error.stdout ?? step.script}`);
  }
}

/** A step's own timeout (60 s by default, 0 for none) capped by what is left
 * of its `until` deadline; spawnSync reads 0 as "no timeout", so never 0. */
export function cliTimeout(own, left) {
  const limit = Math.min(own === undefined ? 60_000 : own || Infinity, left ?? Infinity);
  return Number.isFinite(limit) ? Math.max(1, Math.ceil(limit)) : undefined;
}

function runCliOnce(step, { executable, appData }, left) {
  if (!executable || !appData) {
    return { ok: false, error: "cli step needs the smoke binary and app data folder" };
  }
  const fakeAgents = join(dirname(fileURLToPath(import.meta.url)), "..", "tests", "fake-agent", "bin");
  const started = Date.now();
  const done = spawnSync(executable, step.args, {
    encoding: "utf8",
    timeout: cliTimeout(step.timeout, left),
    // A CLI that ignores SIGTERM must not outlive the deadline.
    killSignal: "SIGKILL",
    env: {
      ...process.env,
      PATH: [fakeAgents, process.env.PATH].filter(Boolean).join(delimiter),
      MONOCODE_APP_DATA_DIR: appData,
      // An engine the CLI starts keeps the fake agents first (debug builds).
      MONOCODE_SMOKE: "cli",
      MONOCODE_FAKE_AGENTS: fakeAgents,
      ...(step.env ?? {}),
    },
  });
  const ms = Date.now() - started;
  const marks = step.name ? { [step.name]: ms } : {};
  const output = `${done.stdout ?? ""}${done.stderr ?? ""}`;
  const wanted = step.expectCode ?? 0;
  if (done.status !== wanted) {
    return { ok: false, marks, error: `cli ${step.args.join(" ")}: exit ${done.status}, wanted ${wanted}: ${output.slice(0, 300)}` };
  }
  if (step.expect !== undefined && !output.includes(step.expect)) {
    return { ok: false, marks, error: `cli ${step.args.join(" ")}: output lacks ${JSON.stringify(step.expect)}: ${output.slice(0, 300)}` };
  }
  return { ok: true, marks };
}

/** `killEngine`: SIGKILL the engine recorded in `<appData>/engine/running.json`. */
export function killEngineStep({ appData }) {
  try {
    const running = JSON.parse(readFileSync(join(appData, "engine", "running.json"), "utf8"));
    const pid = Number(running.pid);
    if (!Number.isInteger(pid) || pid <= 1) return { ok: false, error: "no engine pid in running.json" };
    // A stale record's pid may now belong to another process: only the host
    // bundle serving this app's data dir is killed (the match the app uses).
    const command = spawnSync("/bin/ps", ["-ww", "-o", "command=", "-p", String(pid)], { encoding: "utf8" }).stdout ?? "";
    if (!command.includes("monocode-host") || !command.includes(` serve --data-dir ${join(appData, "engine")} --port `)) {
      return { ok: false, error: `killEngine: pid ${pid} is not a running engine` };
    }
    process.kill(pid, "SIGKILL");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: `killEngine: ${error instanceof Error ? error.message : String(error)}` };
  }
}

export function mergeMcpResults(result, mcpSteps, marks) {
  return {
    ...result,
    marks: { ...result.marks, ...marks },
    steps: result.steps?.map((step) => mcpSteps.has(`monocode-mcp-step:${step.i}`)
      ? { ...step, do: "mcp" }
      : mcpSteps.has(`monocode-cli-step:${step.i}`) ? { ...step, do: "cli" }
      : mcpSteps.has(`monocode-node-step:${step.i}`) ? { ...step, do: "node" }
      : mcpSteps.has(`monocode-kill-engine:${step.i}`) ? { ...step, do: "killEngine" } : step),
  };
}

const endpointFor = (appData) => join(appData, "mcp-endpoint");

/**
 * `bind: {name, project, title}` lists the project's sessions first and puts
 * the id of the one whose title holds `title` in place of `{{bind:name}}`.
 */
async function bindSession(step, endpointFile, bin) {
  const { name, project, title } = step.bind;
  const replies = await runClient({
    bin, token: step.token, endpointFile,
    calls: [{ tool: "monocode_sessions_list", arguments: { project } }],
  });
  const text = replies[2]?.result?.content?.[0]?.text ?? "";
  const found = (JSON.parse(text).sessions ?? []).find((entry) => String(entry.title).includes(title));
  if (!found) throw new Error(`MCP bind: no session titled ${title}`);
  return JSON.parse(JSON.stringify(step.calls).replaceAll(`{{bind:${name}}}`, found.id));
}

async function runMcpStep(step, { executable, appData }) {
  if (!executable || !appData) {
    return { ok: false, error: "MCP step needs the smoke binary and app data folder" };
  }
  const marks = {};
  try {
    if (step.bind) {
      step = { ...step, calls: await bindSession(step, endpointFor(appData), executable) };
    }
    const replies = await runClient({
      bin: executable, token: step.token, endpointFile: join(appData, "mcp-endpoint"), calls: step.calls,
      onReply: (reply) => {
        if (reply.id >= 3) {
          marks[`${step.name}.${reply.id - 3}`] = reply.ms;
        }
      },
    });
    for (const [index, call] of step.calls.entries()) {
      const reply = replies[index + 2];
      const result = reply?.result;
      if (!result || !Array.isArray(result.content)) {
        throw new Error(`MCP call ${index} returned no tool result`);
      }
      const text = result.content.filter((item) => item.type === "text").map((item) => item.text).join("\n");
      if (result.isError !== (call.expectError ?? false)) {
        throw new Error(`MCP call ${index}: isError was ${result.isError}, wanted ${call.expectError ?? false}: ${text.slice(0, 300)}`);
      }
      if (call.expect !== undefined && !text.includes(call.expect)) {
        throw new Error(`MCP call ${index}: reply lacks ${JSON.stringify(call.expect)}`);
      }
    }
    return { ok: true, marks };
  } catch (error) {
    return redactToken({ ok: false, error: error.message, marks }, step.token);
  }
}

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

/**
 * Removes the worktrees and branches that the last smoke run's chats made in
 * `repo`. Scripts without a temp project open the real one, so every run would
 * leave a worktree there. Only temporary names made after the smoke data folder
 * count: a script may also open a worktree someone works in.
 */
export function removeSmokeWorktrees(appData, repo) {
  const db = join(appData, "monocode.db");
  if (!existsSync(db)) return [];
  const read = spawnSync(
    "sqlite3",
    ["-readonly", db, "SELECT DISTINCT worktree_cwd FROM sessions WHERE worktree_cwd <> ''"],
    { encoding: "utf8" },
  );
  if (read.status !== 0) {
    console.warn(`smoke: could not read old worktrees: ${read.error ?? read.stderr}`);
    return [];
  }
  const used = new Set(read.stdout.split("\n").filter(Boolean));
  const started = statSync(appData).birthtimeMs;
  const git = (...args) => spawnSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  const removed = [];
  for (const block of git("worktree", "list", "--porcelain").stdout.split("\n\n")) {
    const path = /^worktree (.+)$/m.exec(block)?.[1];
    const branch = /^branch refs\/heads\/(mc\/[0-9a-f]{8})$/m.exec(block)?.[1];
    if (!path || !branch || !used.has(path) || !existsSync(path)) continue;
    if (statSync(path).birthtimeMs < started) continue;
    // Someone may have worked in it since: any file or commit of its own keeps it.
    const status = git("-C", path, "status", "--porcelain", "--ignored", "--untracked-files=all");
    const linked = lstatSync(join(path, "node_modules"), { throwIfNoEntry: false })?.isSymbolicLink();
    const files = status.stdout.split("\n").filter((line) => line && !(linked && line === "!! node_modules"));
    if (status.status !== 0 || files.length > 0) continue;
    if (git("merge-base", "--is-ancestor", branch, "HEAD").status !== 0) continue;
    if (git("worktree", "remove", path).status !== 0) continue;
    git("branch", "-d", branch);
    removed.push(path);
  }
  return removed;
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
    if (spec.conflict) {
      // Leaves a merge stopped on one conflicted file.
      const write = (text) => writeFileSync(join(dir, Object.keys(files)[0]), text);
      const commit = (text) => gitOrThrow(dir, [...identity, "commit", "-am", text]);
      gitOrThrow(dir, ["checkout", "-b", "other"]);
      write("theirs\n");
      commit("theirs");
      gitOrThrow(dir, ["checkout", "main"]);
      write("ours\n");
      commit("ours");
      spawnSync("git", [...identity, "merge", "other"], { cwd: dir });
    }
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
export async function runHostStep(step, context) {
  const { project, mcpSteps } = context;
  if (step.do === "node" && mcpSteps) {
    return { ok: false, error: "refusing an unrouted node command" };
  }
  if ((step.do === "file" || step.do === "write") && mcpSteps?.has(step.path)) {
    step = mcpSteps.get(step.path);
  }
  if (step.do === "cli") {
    return runCliStep(step, context);
  }
  if (step.do === "node") {
    if (!mcpSteps) {
      step = expandHub(step);
      validateNodeStep(step);
    }
    return runCommand(step, (left) => runNodeOnce(step, left, context.signal), context.signal);
  }
  if (step.do === "killEngine") {
    return killEngineStep(context);
  }
  if (step.do === "mcp") {
    return runMcpStep(step, context);
  }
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
  const controller = new AbortController();
  const host = { ...context, mcpSteps: context.mcpSteps ?? new Map(), signal: controller.signal };
  const handled = new Set();
  const marks = {};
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
        const result = await runHostStep(step, host);
        if (stopped) return;
        Object.assign(marks, result.marks);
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
    marks,
    stop() {
      stopped = true;
      controller.abort();
      clearInterval(timer);
    },
  };
}

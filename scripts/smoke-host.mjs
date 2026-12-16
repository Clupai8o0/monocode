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
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runClient, redactToken } from "./mcp-client.mjs";

const DEFAULT_TIMEOUT_MS = 5000;
const POLL_MS = 50;
const GLOB_CHARS = /[*?]/;

/** A `cli` step becomes a write step the page already sends here; Node runs it. */
function routeCliStep(step, key, cliSteps) {
  if (!Array.isArray(step.args) || step.args.some((arg) => typeof arg !== "string")) {
    throw new Error("cli steps need args, an array of strings");
  }
  const path = `monocode-cli-step:${key}`;
  cliSteps.set(path, step);
  return { do: "write", path, delete: true };
}

/** The page already supports file host steps; keep MCP and CLI routing in Node. */
export function routeMcpSteps(script) {
  const mcpSteps = new Map();
  const steps = script.steps.map((step, index) => {
    if (step.do === "cli") {
      return routeCliStep(step, index, mcpSteps);
    }
    if (step.do === "killEngine") {
      // Node kills the smoke app's background engine (chaos smokes).
      const path = `monocode-kill-engine:${index}`;
      mcpSteps.set(path, step);
      return { do: "write", path, delete: true };
    }
    if (step.do === "measure" && step.action?.do === "cli") {
      return { ...step, action: routeCliStep(step.action, `${index}.action`, mcpSteps) };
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
  const until = Number(step.until) > 0 ? Date.now() + Number(step.until) : 0;
  const started = Date.now();
  for (;;) {
    // Each try only gets the time left before the deadline.
    const left = until ? Math.max(1, until - Date.now()) : undefined;
    const result = runCliOnce(step, context, left);
    if (result.ok || !until || Date.now() >= until) {
      if (until && step.name) result.marks = { [step.name]: Date.now() - started };
      return result;
    }
    // Never sleep past the deadline, nor start a try after it.
    await sleep(Math.min(250, Math.max(0, until - Date.now())));
    if (Date.now() >= until) {
      if (step.name) result.marks = { [step.name]: Date.now() - started };
      return result;
    }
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
export async function runHostStep(step, context) {
  const { project, mcpSteps } = context;
  if ((step.do === "file" || step.do === "write") && mcpSteps?.has(step.path)) {
    step = mcpSteps.get(step.path);
  }
  if (step.do === "cli") {
    return runCliStep(step, context);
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
        const result = await runHostStep(step, context);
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
      clearInterval(timer);
    },
  };
}

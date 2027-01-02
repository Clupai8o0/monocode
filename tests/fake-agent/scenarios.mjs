import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout } from "node:timers/promises";

export const FILE_CONTENT = "Written by fake-agent.\n";
export const SHELL_COMMAND = "printf 'fake shell finished\\n'";
export const SHELL_OUTPUT = "fake shell finished\n";
export const QUESTION = "Which color?";
export const OPTIONS = [
  { label: "Red", description: "Choose red" },
  { label: "Blue", description: "Choose blue" },
];
export const CLAUDE_USAGE = {
  input_tokens: 100,
  output_tokens: 20,
  cache_read_input_tokens: 40,
  cache_creation_input_tokens: 10,
};
export const CODEX_USAGE = {
  inputTokens: 140,
  cachedInputTokens: 40,
  cacheWriteInputTokens: 10,
  outputTokens: 20,
  reasoningOutputTokens: 0,
  totalTokens: 160,
};

const names = new Set([
  "reply",
  // Codex only: the turn is refused before it starts.
  "fail-start",
  "say",
  // Codex only: a finished plan card.
  "plan",
  "long",
  "memory",
  "tool",
  "edit",
  "shell-write",
  "shell-rm",
  "pr-create",
  "approval",
  "question",
  "slow-start",
  "crash",
  // Claude only: the reply is cut off, or the process is killed, part-way.
  "dropped",
  "killed",
  "hang",
  "background",
  "limit",
  "garbage",
  "double-complete",
  "deaf",
  "compact",
  "late",
  "recall",
  "app",
  "control",
  "checklist-tool",
  "peer-send",
]);
const token = /\[\[fake:([\s\S]*?)\]\]/;
const started = performance.now();

function logLine(dir, line) {
  if (process.env.FAKE_AGENT_LOG) {
    appendFileSync(
      process.env.FAKE_AGENT_LOG,
      `${JSON.stringify({ t: Math.floor(performance.now() - started), at: Date.now(), pid: process.pid, dir, line })}\n`,
    );
  }
}

export function printVersion(version) {
  writeLine(version);
}

export function writeLine(line) {
  logLine("out", line);
  process.stdout.write(`${line}\n`);
}

export function uniqueId(prefix) {
  return `${prefix}-${randomUUID()}`;
}

export function abortable(promise, signal) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
    promise
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", abort));
  });
}

// Title and branch-name prompts quote the user's message and say "Do not call
// tools." A real agent obeys, so file-writing scenarios must not run there:
// they would change the worktree before the turn's before snapshot.
const WRITING = new Set([
  "edit",
  "shell-write",
  "shell-rm",
  "pr-create",
  "app",
  "control",
  "peer-send",
]);
const NO_TOOLS = "Do not call tools.";

export function scenarioFor(text = "") {
  const parsed = parseScenario(text);
  if (WRITING.has(parsed.name) && text.includes(NO_TOOLS)) {
    return parseScenario("[[fake:reply]]");
  }
  return parsed;
}

export function limitResetAt(reset) {
  return reset === undefined ? 4102444800 : Math.floor(Date.now() / 1000 + reset);
}

function memoryNumber(key, raw) {
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0 || value > 4096) {
    throw new Error(`${key} must be greater than 0 and at most 4096`);
  }
  return value;
}

function parseScenario(text) {
  const match = text.match(token);
  const source = match?.[1] ?? process.env.FAKE_AGENT_SCENARIO ?? "reply";
  const body = source.match(token)?.[1] ?? source;
  const words = body.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g) ?? [];
  const name = words.shift() ?? "reply";
  // A title helper only quotes the memory request, even if it is invalid.
  if (name === "memory" && text.includes(NO_TOOLS)) {
    return parseScenario("[[fake:reply]]");
  }
  if (!names.has(name)) {
    throw new Error(`Unknown fake scenario: ${name}`);
  }
  try {
    return parseOptions(name, words, !!match);
  } catch (error) {
    // OpenCode needs to distinguish invalid requests from unsupported scenarios.
    error.scenario = name;
    throw error;
  }
}

function parseOptions(name, words, explicit) {
  const options = Object.fromEntries(
    words.map((word) => {
      if (name === "compact" && word === "deaf") return ["deaf", true];
      const at = word.indexOf("=");
      if (at < 1) {
        throw new Error(`Expected key=value: ${word}`);
      }
      return [
        word.slice(0, at),
        word.slice(at + 1).replace(/^(["'])(.*)\1$/s, "$2"),
      ];
    }),
  );
  const defaults = { long: 20, memory: 30, tool: 1, "slow-start": 8, background: 5 };
  const secs = Number(options.secs ?? defaults[name] ?? 1);
  if (!Number.isFinite(secs) || secs < 0) {
    throw new Error("secs must be a finite non-negative number");
  }
  const reset = options.reset === undefined ? undefined : Number(options.reset);
  if (reset !== undefined && (!Number.isFinite(reset) || reset < 0)) {
    throw new Error("reset must be a finite non-negative number");
  }
  if (options.ask !== undefined && options.ask !== "always") {
    throw new Error("ask must be always");
  }
  return {
    name,
    secs,
    mb: name === "memory" ? memoryNumber("mb", options.mb) : undefined,
    grow: name === "memory" && options.grow !== undefined
      ? memoryNumber("grow", options.grow)
      : undefined,
    deaf: options.deaf === true,
    reset,
    // The turn the finished job starts: hang never ends, limit hits the limit.
    wake: options.wake,
    path: options.path ?? "fake-agent.txt",
    // lines=N: N numbered lines of code, for the lead nudge (slot 8b).
    text:
      options.lines !== undefined
        ? Array.from(
            { length: Math.min(5000, Math.max(0, Number(options.lines) | 0)) },
            (_, i) => `export const line${i + 1} = ${i + 1};\n`,
          ).join("")
        : (options.text ?? "Written by shell.\n").replace(/\\n/g, "\n"),
    mode: options.mode,
    action: options.action ?? "sessions.list",
    json: options.json ?? "{}",
    to: options.to,
    appPrompt: options.prompt ?? "",
    repeat: options.repeat,
    project: options.project,
    // ask=always: request approval even in full access, like a real
    // agent asking for an explicit escalation.
    askAlways: options.ask === "always",
    // approval cmd="...": the command the approval names. It is never run.
    command: options.cmd,
    // reply close="...": ends the reply on that line (a session's close line).
    close: options.close,
    // context=N: the Codex token report says N tokens are in the window (slot 11b).
    context:
      options.context !== undefined && Number(options.context) > 0
        ? Math.round(Number(options.context))
        : undefined,
    explicit,
  };
}

export function userText(content) {
  if (typeof content === "string") {
    return content;
  }
  return Array.isArray(content)
    ? content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n")
    : "";
}

export function cleanPrompt(text) {
  return text.replace(token, "").trim() || "hello";
}

/** ACP prompts can include app notes. Only the user's text drives the fake. */
export function acpText(text) {
  return text.replace(/<(monocode_\w+)>[\s\S]*?<\/\1>/g, "").trim();
}

export function acpReply(text) {
  const message = text.replace(token, "").trim();
  return message ? `You said: ${message}` : "";
}

async function holdMemory({ mb, grow, secs }, signal, emit) {
  signal.throwIfAborted();
  const size = Math.ceil(mb * 1024 * 1024);
  // Thousands of zero-delay timers can still take seconds in a fast test.
  const ramp = (grow ?? 0) * Math.min(1, delaySpeed());
  const buffer = new ArrayBuffer(0, { maxByteLength: size });
  const bytes = new Uint8Array(buffer);
  function reach(target) {
    const start = buffer.byteLength;
    buffer.resize(target);
    // Reserved pages only count toward resident memory once written.
    bytes.fill(1, start);
  }
  try {
    if (!ramp) {
      reach(size);
    }
    await emit(`Holding ${mb} MB\n`);
    if (ramp) {
      const steps = Math.max(2, Math.ceil(ramp * 4));
      for (let i = 1; i <= steps; i++) {
        await delay(grow / steps, signal);
        reach(Math.floor(size * i / steps));
      }
    }
    await delay(secs, signal);
  } finally {
    // A stopped agent can sit idle for a long time before the next GC.
    buffer.resize(0);
  }
  signal.throwIfAborted();
  await emit("Memory released\n");
}

export async function acpStream(scenario, signal, emit) {
  if (scenario.name === "memory") {
    await holdMemory(scenario, signal, emit);
  } else if (scenario.name === "long") {
    await longStream(scenario.secs, signal, emit);
    signal.throwIfAborted();
    emit("Long stream completed.\n");
  } else {
    emit("Waiting for interrupt.\n");
    await waitForAbort(signal);
  }
}

export function waitForCompaction(armed, signal) {
  return armed?.deaf ? waitForAbort(signal) : delay(armed?.secs ?? 0.05, signal);
}

export function argValue(args, name, fallback) {
  const at = args.indexOf(name);
  return at >= 0
    ? (args[at + 1] ?? fallback)
    : (args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1) ??
        fallback);
}

function delaySpeed() {
  const speed = Number(process.env.FAKE_AGENT_SPEED ?? 1);
  if (!Number.isFinite(speed) || speed < 0) {
    throw new Error("FAKE_AGENT_SPEED must be a finite non-negative number");
  }
  return speed;
}

export async function delay(seconds, signal) {
  // Keep very long scenarios cancellable without Node's 32-bit timer overflow.
  let ms = seconds * 1000 * delaySpeed();
  do {
    const chunk = Math.min(ms, 2 ** 31 - 1);
    await setTimeout(chunk, undefined, { signal });
    ms -= chunk;
  } while (ms > 0);
}

export async function stream(text, seconds, signal, emit) {
  const pieces = text.match(/[\s\S]{1,24}/g) ?? [""];
  for (const piece of pieces) {
    signal.throwIfAborted();
    emit(piece);
    await delay(seconds / pieces.length, signal);
  }
}

export async function longStream(seconds, signal, emit) {
  const count = Math.max(1, Math.ceil(seconds / 0.25));
  for (let i = 0; i < count; i++) {
    signal.throwIfAborted();
    emit(`Streaming step ${i + 1}.\n`);
    await delay(seconds / count, signal);
  }
}

export function waitForAbort(signal) {
  return new Promise((_, reject) => {
    if (signal.aborted) {
      reject(signal.reason);
      return;
    }
    signal.addEventListener("abort", () => reject(signal.reason), {
      once: true,
    });
  });
}

function redactedLine(frame, line) {
  const meta =
    frame?.method === "authenticate" &&
    frame.params &&
    typeof frame.params === "object"
      ? frame.params._meta
      : undefined;
  if (
    !meta ||
    typeof meta !== "object" ||
    !Object.prototype.hasOwnProperty.call(meta, "api_key")
  ) {
    return line;
  }
  return JSON.stringify({
    ...frame,
    params: {
      ...frame.params,
      _meta: { ...meta, api_key: "[redacted]" },
    },
  });
}

export function createWire(handle) {
  function emit(frame) {
    const line = JSON.stringify(frame);
    logLine("out", line);
    process.stdout.write(`${line}\n`);
  }
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    let frame;
    try {
      frame = JSON.parse(line);
    } catch (error) {
      logLine("in", line);
      fatal(error);
      return;
    }
    logLine("in", redactedLine(frame, line));
    try {
      Promise.resolve(handle(frame)).catch(fatal);
    } catch (error) {
      fatal(error);
    }
  });
  return emit;
}

export function fatal(error) {
  process.stderr.write(`fake-agent: ${error.message ?? error}\n`, () =>
    process.exit(1),
  );
}

export class Transcript {
  constructor(provider, id, resume = false) {
    this.id = id || randomUUID();
    const home = process.env.FAKE_AGENT_HOME || join(tmpdir(), "fake-agent");
    const key = createHash("sha256").update(this.id).digest("hex");
    this.path = join(home, provider, `${key}.json`);
    this.turns = resume
      ? JSON.parse(readFileSync(this.path, "utf8")).turns
      : [];
    this.resumed = resume;
    if (!resume) {
      this.persist();
    }
  }

  describe(model, effort) {
    return `model=${model} effort=${effort}${this.resumed ? `; resumed, ${this.turns.length} earlier turns` : ""}`;
  }

  previousUser() {
    const saved = JSON.parse(readFileSync(this.path, "utf8"));
    return saved.turns.findLast((turn) => !turn.origin)?.user ?? "";
  }

  save(turn) {
    this.turns.push(turn);
    this.persist();
  }

  persist() {
    mkdirSync(dirname(this.path), { recursive: true });
    const temporary = `${this.path}.${process.pid}.tmp`;
    writeFileSync(
      temporary,
      `${JSON.stringify({ id: this.id, turns: this.turns }, null, 2)}\n`,
    );
    renameSync(temporary, this.path);
  }
}

/** Single-quote a string for /bin/sh. */
export function shellQuote(value) {
  return `'${String(value).replace(/'/g, `'\\''`)}'`;
}

export function shellWriteCommand(path, text, mode) {
  if (mode !== undefined && !/^[0-7]{3,4}$/.test(mode)) {
    throw new Error("mode must be octal like 755");
  }
  const format = text
    .replace(/\\/g, "\\\\")
    .replace(/%/g, "%%")
    .replace(/\n/g, "\\n");
  const dir = dirname(path);
  const prefix = dir === "." ? "" : `mkdir -p ${shellQuote(dir)} && `;
  const write = `${prefix}printf ${shellQuote(format)} > ${shellQuote(path)}`;
  return mode ? `${write} && chmod ${mode} ${shellQuote(path)}` : write;
}

export function shellRmCommand(path) {
  return `rm -f ${shellQuote(path)}`;
}

/** Really runs the command in a child shell, cwd = the agent's cwd. */
export function runShell(command) {
  const done = spawnSync("/bin/sh", ["-c", command], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  if (done.status !== 0) {
    throw new Error(
      `shell command failed (${done.status}): ${done.stderr || command}`,
    );
  }
  return done.stdout;
}

/** `<MONOCODE_FAKE_AGENTS>/gh`, or undefined when that file is not there. No PATH lookup. */
function fakeGhBin() {
  const dir = process.env.MONOCODE_FAKE_AGENTS;
  if (typeof dir !== "string" || dir.trim() === "") return undefined;
  const bin = join(dir, "gh");
  try {
    if (!statSync(bin).isFile()) return undefined;
  } catch {
    return undefined;
  }
  return bin;
}

/** Runs the fake `gh pr create --fill` with no shell. Never prints the environment. */
function runPrCreate() {
  const bin = fakeGhBin();
  if (!bin) return { output: "fake gh not available", opened: false };
  const done = spawnSync(bin, ["pr", "create", "--fill"], {
    cwd: process.cwd(),
    encoding: "utf8",
  });
  return {
    output: `${done.stdout ?? ""}${done.stderr ?? ""}`,
    opened: done.status === 0,
  };
}

/** Like runShell, but reports a failing exit instead of throwing. */
export function runShellCapture(command) {
  const done = spawnSync("/bin/sh", ["-c", command], {
    cwd: process.cwd(),
    encoding: "utf8",
    timeout: 20000,
  });
  return {
    status: done.status ?? -1,
    stdout: done.stdout ?? "",
    stderr: done.stderr || (done.error ? String(done.error.message) : ""),
  };
}

// The note holds a shell-quoted executable path followed by ` app`.
const APP_NOTE = /Run `(.+? app) --help`/;

// The note rides only on a session's first turn; later turns in the same
// project reuse the CLI path the first one saw.
function appCliMemo() {
  const key = createHash("sha256").update(process.cwd()).digest("hex").slice(0, 16);
  return join(tmpdir(), `monocode-fake-app-cli-${key}`);
}

function rememberedAppCli() {
  try {
    return readFileSync(appCliMemo(), "utf8") || undefined;
  } catch {
    return undefined;
  }
}

/** Keeps the CLI path a prompt's note names, and returns it. */
function rememberAppCli(prompt) {
  const cli = typeof prompt === "string" ? prompt.match(APP_NOTE)?.[1] : undefined;
  if (cli) {
    try {
      writeFileSync(appCliMemo(), cli);
    } catch {
      // Best effort: a later turn just reports the note missing.
    }
  }
  return cli;
}

function parseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** Runs the app CLI named by the note in the prompt; returns the reply text. */
async function playApp(scenario, driver) {
  const cli = rememberAppCli(driver.prompt) ?? rememberedAppCli();
  if (!cli) {
    return "App CLI note missing.";
  }
  // Each call's wall time goes in the reply so a smoke can check speed budgets.
  const timings = [];
  const run = async (action, json) => {
    const begun = performance.now();
    const done = await driver.shellEdit(
      `${cli} ${action} --json ${shellQuote(json)}`,
      true,
    );
    timings.push(`${action} ${Math.round(performance.now() - begun)} ms`);
    return done;
  };
  let action = scenario.action;
  let json = scenario.json;
  if (scenario.project !== undefined) {
    json = JSON.stringify({ ...parseJson(json), project: scenario.project });
  }
  if (scenario.to !== undefined) {
    const listed = await run(
      "sessions.list",
      scenario.project === undefined
        ? "{}"
        : JSON.stringify({ project: scenario.project }),
    );
    // The app CLI wraps output as {"ok":true,"result":{cwd,sessions,...}}.
    const parsed = parseJson(listed.stdout);
    const data = parsed?.result ?? parsed;
    const sessions = Array.isArray(data) ? data : (data?.sessions ?? []);
    const peers = sessions.filter((s) => !s.self && !s.archived);
    // to=other takes the first idle peer; any other value matches a title.
    const pick =
      scenario.to === "other"
        ? (peers.find((s) => !s.busy) ?? peers[0])
        : peers.find((s) => String(s.title ?? "").includes(scenario.to));
    if (!pick) {
      const output = `${listed.stdout}${listed.stderr}`.trim();
      return output
        ? `No other session. sessions.list exit ${listed.status}\n\n\`\`\`\n${output.slice(0, 4000)}\n\`\`\``
        : "No other session.";
    }
    action = "sessions.send";
    json = JSON.stringify({ sessionId: pick.id, prompt: scenario.appPrompt });
  }
  // `<<fake:...>>` in the JSON becomes `[[fake:...]]`, so a started session
  // can get its own scenario without closing this token early.
  json = json.replaceAll("<<fake:", "[[fake:").replaceAll(">>", "]]");
  // %run% is the rented GPU that is on and %storage% the newest storage, as a real agent reads them first.
  if (/%(run|storage)%/.test(json)) {
    const answer = parseJson((await run("runpod.status", "{}")).stdout);
    const { runs = [], storage = [] } = answer?.result ?? answer ?? {};
    json = json.replaceAll("%run%", runs.at(-1)?.id ?? "").replaceAll("%storage%", storage.at(-1)?.id ?? "");
  }
  // repeat=N runs the action N times in one turn; %n% in the JSON is 1..N.
  const times = Math.max(1, Math.min(10, Number(scenario.repeat ?? 1) || 1));
  const results = [];
  for (let n = 1; n <= times; n++) {
    const done = await run(action, json.replaceAll("%n%", String(n)));
    const body = `${done.stdout}${done.stderr ? `\n${done.stderr}` : ""}`;
    results.push({ status: done.status, body });
  }
  const status = results.find((r) => r.status !== 0)?.status ?? 0;
  const body = results.map((r) => r.body).join("\n");
  return `App CLI ${action} exit ${status}\n\nTimings: ${timings.join(", ")}\n\n\`\`\`\n${body.slice(0, 4000)}\n\`\`\``;
}

const CONTROL_NOTE = /Run `(.+? control) --help`/;

/** A lead's orchestration call: control ACTION --json JSON, like the app CLI. */
async function playControl(scenario, driver) {
  const cli = driver.prompt.match(CONTROL_NOTE)?.[1];
  if (!cli) {
    return "Control CLI note missing.";
  }
  // `%task:TITLE%` stands for the id the app gave that task, which a script
  // cannot know ahead: ask the run for it.
  let json = scenario.json;
  const named = json.match(/%task:([^%]+)%/);
  if (named) {
    const listed = await driver.shellEdit(`${cli} list --json '{}'`, true);
    let id;
    try {
      const out = JSON.parse(listed.stdout.trim().split("\n").pop());
      const tasks = (out.run ?? out.result?.run)?.tasks ?? [];
      id = tasks.find((task) => task.title === named[1])?.id;
    } catch {
      id = undefined;
    }
    if (!id) {
      return `Control CLI ${scenario.action}: no task titled ${named[1]}.`;
    }
    json = json.replaceAll(named[0], id);
  }
  const begun = performance.now();
  const done = await driver.shellEdit(
    `${cli} ${scenario.action} --json ${shellQuote(json)}`,
    true,
  );
  const ms = Math.round(performance.now() - begun);
  const body = `${done.stdout}${done.stderr ? `\n${done.stderr}` : ""}`;
  return `Control CLI ${scenario.action} exit ${done.status}\n\nTimings: ${scenario.action} ${ms} ms\n\n\`\`\`\n${body.slice(0, 4000)}\n\`\`\``;
}

export function editFile(path) {
  // This is the only scenario that writes outside the transcript/log store.
  const file = resolve(process.cwd(), path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, FILE_CONTENT);
  return file;
}

/** Pending permissions/questions must be released by interruption, too. */
export function pendingReply(pending, id, signal, send) {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const abort = () => {
      pending.delete(id);
      reject(signal.reason);
    };
    pending.set(id, (value) => {
      pending.delete(id);
      signal.removeEventListener("abort", abort);
      resolve(value);
    });
    signal.addEventListener("abort", abort, { once: true });
    send();
  });
}

/** Shared deterministic script, with provider-specific wire operations. */
export async function play(scenario, driver) {
  const { name, secs, path } = scenario;
  // The first turn need not be an `app` one: any scenario keeps the note.
  rememberAppCli(driver.prompt);
  if (["garbage", "double-complete", "late"].includes(name) && !driver.codex) {
    throw new Error(`${name} is a Codex-only scenario`);
  }
  if (name === "limit") {
    return "limit";
  }
  if (name === "say") {
    await driver.say(scenario.text);
    return "completed";
  }
  if (name === "memory") {
    await holdMemory(scenario, driver.signal, (text) => driver.say(text, 0));
    return "completed";
  }
  if (name === "plan") {
    driver.plan(scenario.text);
    return "completed";
  }
  if (name === "crash") {
    await driver.say("Before crash.\n", 0.1);
    fatal(new Error("scripted crash"));
    await waitForAbort(driver.signal);
  }
  if (name === "dropped" || name === "killed") {
    if (!driver.cutOff) {
      throw new Error(`${name} is a Claude-only scenario`);
    }
    await driver.say("First half.\n", 0.1);
    return driver.cutOff(name);
  }
  if (name === "hang" || name === "deaf") {
    await driver.hang();
  }
  if (name === "long") {
    await driver.long(secs);
    await driver.say(`Long stream completed. ${driver.describe()}\n`, 0);
    return "completed";
  }
  if (name === "recall") {
    await driver.say(`Previous user: ${driver.previousUser()}; ${driver.describe()}\n`, 0);
  } else if (name === "tool") {
    await driver.shell(secs);
    await driver.say(`Shell completed. ${driver.describe()}\n`);
  } else if (name === "edit") {
    await driver.edit(path);
    await driver.say(`Wrote ${path}. ${driver.describe()}\n`);
  } else if (name === "shell-write" || name === "shell-rm") {
    const command =
      name === "shell-rm"
        ? shellRmCommand(path)
        : shellWriteCommand(path, scenario.text, scenario.mode);
    await driver.shellEdit(command);
    await driver.say(`Ran shell on ${path}. ${driver.describe()}\n`);
  } else if (name === "pr-create") {
    const done = await driver.shellEdit(
      "gh pr create --fill",
      false,
      runPrCreate,
    );
    await driver.say(
      `${done?.opened ? "Opened the pull request." : "No pull request opened."}\n`,
    );
  } else if (name === "app") {
    await driver.say(`${await playApp(scenario, driver)}\n`);
  } else if (name === "control") {
    await driver.say(`${await playControl(scenario, driver)}\n`);
  } else if (name === "approval") {
    const allowed =
      (!scenario.askAlways && driver.fullAccess()) ||
      (await driver.approve(scenario.command));
    if (allowed) {
      await driver.shell(1);
    }
    await driver.say(
      `${allowed ? "Shell completed" : "Permission denied"}. ${driver.describe()}\n`,
    );
  } else if (name === "question") {
    const answer = await driver.question();
    await driver.say(
      `You answered: ${JSON.stringify(answer)}. ${driver.describe()}\n`,
    );
  } else if (name === "background") {
    await driver.background(secs, scenario.wake);
    await driver.say(`Background job started. ${driver.describe()}\n`, 0);
  } else if (name === "checklist-tool") {
    const op = JSON.parse(scenario.json);
    await driver.checklist(op);
    await driver.say(`Checklist tool ran. ${driver.describe()}\n`);
  } else if (name === "peer-send") {
    if (!driver.peerSend || !scenario.to) {
      throw new Error("peer-send needs Claude and a recipient");
    }
    driver.peerSend(scenario.to, scenario.text);
    await driver.say(`Sent to ${scenario.to}`, 0);
  } else {
    await driver.say(
      `**Fake reply**\n\n${driver.describe()}\n\nYou said: ${cleanPrompt(driver.prompt)}\n${
        scenario.close ? `\n${scenario.close}\n` : ""
      }${
        // Slot 8b: a lead nudge gets the one-line reason it asks for.
        driver.prompt.includes("reply with one line starting `Reason:`")
          ? "\nReason: fake lead kept one tight refactor together\n"
          : ""
      }`,
    );
  }
  return "completed";
}

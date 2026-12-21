#!/usr/bin/env node
// Fake outside agent sessions for the Elsewhere smoke (tests/smoke/port-elsewhere.json).
// Everything lives under a fake home (--home) that the app reads through
// MONOCODE_ELSEWHERE_HOME, so no real session or registry is touched.
//
//   start   --home H --cwd C --id ID --name N [--account main|cx] [--status busy|idle] [--turns 150]
//   status  --home H --id ID --status idle|busy
//   stop    --home H --id ID          (kills that fake process by its pid)
//   seed    --home H --cwd C --count 50   (registry files whose processes are gone)
//   note    --project P --session ID --name N --text T [--worktree W] [--branch B] [--days-ago D]
//   worktree --project P --path W --branch B
//   stopall --home H
import { spawn, execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";

function args(argv) {
  const out = { _: argv[0] };
  for (let i = 1; i < argv.length; i += 2) {
    out[argv[i].replace(/^--/, "")] = argv[i + 1];
  }
  return out;
}

const DAYS = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pad = (n) => String(n).padStart(2, "0");

/** Claude Code's `procStart`: a UTC date like "Mon Dec 21 14:36:56 2026". */
function procStart(date) {
  return `${DAYS[date.getUTCDay()]} ${MONTHS[date.getUTCMonth()]} ${date.getUTCDate()} ${pad(date.getUTCHours())}:${pad(date.getUTCMinutes())}:${pad(date.getUTCSeconds())} ${date.getUTCFullYear()}`;
}

const accountDir = (account) => (account === "cx" ? ".claude-exec" : ".claude");
const projectKey = (cwd) => cwd.replace(/[^A-Za-z0-9]/g, "-");

function transcript(count) {
  const lines = [];
  const start = Date.now() - count * 60_000;
  for (let i = 1; i <= count; i += 1) {
    const at = new Date(start + i * 60_000).toISOString();
    if (i % 3 === 1) {
      lines.push({ type: "user", timestamp: at, message: { role: "user", content: `question ${i}<system-reminder>hidden</system-reminder>` } });
    } else if (i % 3 === 2) {
      lines.push({ type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "text", text: `answer ${i}` }] } });
    } else {
      lines.push({ type: "assistant", timestamp: at, message: { role: "assistant", content: [{ type: "tool_use", name: "Bash", input: { command: `echo step ${i}` } }] } });
    }
  }
  return `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`;
}

function record(home, id) {
  const file = join(home, "pids", `${id}.json`);
  return JSON.parse(readFileSync(file, "utf8"));
}

function start(a) {
  const home = a.home;
  const bin = join(home, "bin");
  mkdirSync(bin, { recursive: true });
  const agent = join(bin, "claude");
  if (!existsSync(agent)) {
    symlinkSync("/bin/sleep", agent);
  }
  const child = spawn(agent, ["900"], { detached: true, stdio: "ignore" });
  child.unref();
  const now = new Date();
  const registry = join(home, accountDir(a.account), "sessions");
  mkdirSync(registry, { recursive: true });
  const entry = {
    pid: child.pid,
    sessionId: a.id,
    cwd: a.cwd,
    startedAt: now.getTime(),
    procStart: procStart(now),
    kind: "interactive",
    entrypoint: "cli",
    name: a.name,
    status: a.status ?? "busy",
    updatedAt: now.getTime(),
  };
  const file = join(registry, `${child.pid}.json`);
  writeFileSync(file, JSON.stringify(entry));
  const dir = join(home, accountDir(a.account), "projects", projectKey(a.cwd));
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, `${a.id}.jsonl`), transcript(Number(a.turns ?? 150)));
  mkdirSync(join(home, "pids"), { recursive: true });
  writeFileSync(join(home, "pids", `${a.id}.json`), JSON.stringify({ pid: child.pid, file }));
  console.log(`started ${a.id} pid ${child.pid}`);
}

function status(a) {
  const { file } = record(a.home, a.id);
  const entry = JSON.parse(readFileSync(file, "utf8"));
  entry.status = a.status;
  entry.updatedAt = Date.now();
  writeFileSync(file, JSON.stringify(entry));
  console.log(`status ${a.id} ${a.status}`);
}

function stop(a) {
  const { pid } = record(a.home, a.id);
  // The pid may have been reused: only stop it while it still runs our fake agent.
  let args = "";
  try {
    args = execFileSync("ps", ["-p", String(pid), "-o", "args="], { encoding: "utf8" });
  } catch {
    return;
  }
  if (!args.includes(join(a.home, "bin", "claude"))) return;
  try {
    process.kill(pid, "SIGTERM");
  } catch {
    // already gone
  }
  rmSync(join(a.home, "pids", `${a.id}.json`), { force: true });
  console.log(`stopped ${a.id}`);
}

function stopAll(a) {
  const dir = join(a.home, "pids");
  if (!existsSync(dir)) {
    return;
  }
  for (const name of readdirSync(dir)) {
    stop({ home: a.home, id: name.replace(/\.json$/, "") });
  }
}

function seed(a) {
  const count = Number(a.count ?? 50);
  const folders = [".claude/sessions", ".claude-exec/sessions", ".codex/agent-sessions", ".grok/agent-sessions", ".gemini/agent-sessions"];
  const now = Date.now();
  for (let i = 0; i < count; i += 1) {
    const dir = join(a.home, folders[i % folders.length]);
    mkdirSync(dir, { recursive: true });
    // Pids far above macOS's range, so none of these is alive.
    const pid = 9_000_000 + i;
    writeFileSync(join(dir, `${pid}.json`), JSON.stringify({
      pid,
      sessionId: `seed-session-${String(i).padStart(4, "0")}`,
      cwd: a.cwd,
      startedAt: now - 3_600_000,
      procStart: procStart(new Date(now - 3_600_000)),
      name: `gone-${i}`,
      status: "busy",
      updatedAt: now - 60_000,
    }));
  }
  console.log(`seeded ${count}`);
}

function note(a) {
  const common = execFileSync("git", ["-C", a.project, "rev-parse", "--path-format=absolute", "--git-common-dir"], { encoding: "utf8" }).trim();
  const at = Date.now() / 1000 - Number(a["days-ago"] ?? 0) * 86_400;
  appendFileSync(join(common, "claude-claims-history.jsonl"), `${JSON.stringify({
    event: "note",
    at,
    session: a.session,
    name: a.name,
    worktree: a.worktree ?? a.project,
    branch: a.branch ?? "main",
    text: a.text,
  })}\n`);
  console.log(`noted ${a.session}`);
}

function worktree(a) {
  execFileSync("git", ["-C", a.project, "worktree", "add", "-q", "-b", a.branch, a.path], { stdio: "inherit" });
  console.log(`worktree ${a.path}`);
}

const a = args(process.argv.slice(2));
const commands = { start, status, stop, stopall: stopAll, seed, note, worktree };
if (!commands[a._]) {
  console.error(`unknown command ${a._}`);
  process.exit(2);
}
commands[a._](a);

#!/usr/bin/env node
// Idle CPU and wakeups of the smoke build, per power mode.
//
//   node scripts/perf/power-idle.mjs --mode never|always|follow [--seconds 60] [--out DIR]
//
// Runs scripts/perf/power-idle.template.json (a chat that finished a turn, then idle) with
// `monocode.powerMode` seeded, waits for its idle snapshot, then samples the app
// and the WebKit processes it started with `top` (CPU % and context switches
// per second, the wakeup count) and `ps` (CPU time used). Needs a built smoke bundle (`--no-build`).
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { smokeAppPaths } from "../smoke-lib.mjs";

const repo = resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const arg = (name, fallback) => {
  const index = args.indexOf(`--${name}`);
  return index >= 0 ? args[index + 1] : fallback;
};
const mode = arg("mode", "never");
const seconds = Number(arg("seconds", "60"));
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const outDir = resolve(arg("out", join(repo, ".claude/proof/power-idle", `${mode}-${stamp}`)));
mkdirSync(outDir, { recursive: true });

const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const sh = (cmd, cmdArgs) => {
  try {
    return execFileSync(cmd, cmdArgs, { encoding: "utf8" });
  } catch {
    return "";
  }
};
const webkitPids = () =>
  new Set(
    sh("ps", ["-A", "-o", "pid=,comm="])
      .split("\n")
      .filter((line) => line.includes("com.apple.WebKit"))
      .map((line) => Number(line.trim().split(/\s+/)[0])),
  );
const cpuSeconds = (pid) => {
  const raw = sh("ps", ["-o", "time=", "-p", String(pid)]).trim();
  if (!raw) return null;
  const parts = raw.split(":").map(Number);
  return parts.reduce((total, part) => total * 60 + part, 0);
};

const template = readFileSync(join(repo, "scripts/perf/power-idle.template.json"), "utf8");
const scriptPath = join(outDir, "power-idle.input.json");
// After the snapshot the app waits 3 s, counts its own work for the sample
// window (the same 3 s settle as top below), then idles 30 s more so it is
// still running when top's second sample lands.
const activityMs = seconds * 1000;
const idleWaitMs = 3000 + activityMs + 30_000;
writeFileSync(
  scriptPath,
  template
    .replaceAll("{{powerMode}}", mode)
    .replaceAll('"{{activityMs}}"', String(activityMs))
    .replaceAll('"{{timeoutMs}}"', String(idleWaitMs + 105_000)),
);

// A snapshot left in a reused --out dir must not count as this run's.
rmSync(join(outDir, "01-idle.png"), { force: true });
const before = webkitPids();
const { executable } = smokeAppPaths(repo);
const appPids = () =>
  new Set(
    sh("pgrep", ["-f", `^${executable}$`])
      .split("\n")
      .filter(Boolean)
      .map(Number),
  );
// A smoke app left by an earlier run must not be sampled as this one.
const appsBefore = appPids();
const run = spawn("node", ["scripts/smoke.mjs", scriptPath, "--no-build", "--out", outDir], {
  cwd: repo,
  stdio: ["ignore", "inherit", "inherit"],
});
let exited = false;
const finished = new Promise((done) =>
  run.on("close", (code) => {
    exited = true;
    done(code);
  }),
);

// Wait as long as the smoke script itself may run: a seeded script boots twice,
// and each boot may take its full UI-ready budget on a loaded machine.
let appPid = null;
const deadline = Date.now() + idleWaitMs + 105_000;
while (Date.now() < deadline && !exited && !existsSync(join(outDir, "01-idle.png"))) {
  const fresh = [...appPids()].filter((pid) => !appsBefore.has(pid));
  if (fresh.length > 0) appPid = Math.max(...fresh);
  await sleep(250);
}
if (!appPid || !existsSync(join(outDir, "01-idle.png"))) {
  console.error("power-idle: app never reached the idle snapshot");
  run.kill("SIGTERM");
  // smoke.mjs does not stop the app when it is killed, so stop it here by pid.
  if (appPid) {
    try {
      process.kill(appPid, "SIGTERM");
    } catch (error) {
      console.error(`power-idle: could not stop app ${appPid}: ${error.message}`);
    }
  }
  process.exit(1);
}
await sleep(3000);
const pids = [appPid, ...[...webkitPids()].filter((pid) => !before.has(pid))];
const startCpu = new Map(pids.map((pid) => [pid, cpuSeconds(pid)]));
const topArgs = ["-l", "2", "-s", String(seconds), "-stats", "pid,command,cpu,csw"];
for (const pid of pids) topArgs.push("-pid", String(pid));
const top = sh("top", topArgs);
const endCpu = new Map(pids.map((pid) => [pid, cpuSeconds(pid)]));

// CSW (context switches) is a running count, so wakeups are the second sample
// minus the first; %CPU in the second sample already covers the interval.
// IDLEW would be the better count, but top no longer updates it (macOS 27).
const samples = top.split(/\n(?=PID\s)/).slice(1).map((block) => {
  const rows = new Map();
  for (const line of block.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    if (cols.length >= 4 && pids.includes(Number(cols[0]))) rows.set(Number(cols[0]), cols);
  }
  return rows;
});
if (samples.length < 2 || !samples.every((rows) => rows.has(appPid))) {
  console.error("power-idle: top did not return two samples for the app");
  process.exitCode = 1;
  await finished;
  process.exit(1);
}
const [first, second] = samples.slice(-2);
const processes = [...second.entries()].map(([pid, cols]) => {
  const used = endCpu.get(pid) - startCpu.get(pid);
  const count = (row) => Number(String(row?.at(-1) ?? "").replace(/\+$/, ""));
  const wakeups = count(cols) - (first.has(pid) ? count(first.get(pid)) : count(cols));
  return {
    pid,
    command: cols.slice(1, -2).join(" "),
    topCpuPercent: Number(cols.at(-2)),
    wakeupsPerSec: wakeups / seconds,
    cpuPercentFromTime: Number.isFinite(used) ? (100 * used) / seconds : null,
  };
});
const total = (key) =>
  Math.round(processes.reduce((sum, row) => sum + (row[key] ?? 0), 0) * 100) / 100;
const summary = {
  mode,
  seconds,
  loadAverage: sh("sysctl", ["-n", "vm.loadavg"]).trim(),
  cpuPercent: total("topCpuPercent"),
  cpuPercentFromTime: total("cpuPercentFromTime"),
  wakeupsPerSec: total("wakeupsPerSec"),
  processes,
};
const exitCode = await finished;
// Frames, timer fires and running animations the page itself counted. They do
// not move with machine load, unlike CPU and context switches.
const resultPath = join(outDir, "result.json");
const timings = existsSync(resultPath)
  ? JSON.parse(readFileSync(resultPath, "utf8")).timings ?? {}
  : {};
summary.page = {
  framesPerSec: (timings["idle-frames"] ?? NaN) / seconds,
  timerFiresPerSec: (timings["idle-timers"] ?? NaN) / seconds,
  runningAnimations: timings["idle-animations"] ?? null,
};
writeFileSync(join(outDir, "power-idle.json"), JSON.stringify(summary, null, 2));
console.log(JSON.stringify(summary, null, 2));
if (exitCode !== 0 || !Number.isFinite(summary.page.framesPerSec)) {
  console.error("power-idle: smoke run failed or recorded no page counts");
  process.exit(1);
}

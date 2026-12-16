#!/usr/bin/env node
// Slot 10 acceptance check 1: the `monocode` CLI with no window open.
// Starts the background engine itself on a throwaway app data folder, makes a
// project, runs a turn on the fake Codex, and checks budgets, errors and that
// no credential leaks. Usage:
//   node tests/cli/cli-e2e.mjs [--bin <monocode executable>]
// Default bin: src-tauri/target/debug/monocode (build it with
//   cargo build --manifest-path src-tauri/Cargo.toml --bin monocode).
// Needs build/host/monocode-host.mjs (npm run host:build).
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { loadavg, tmpdir } from "node:os";
import { delimiter, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const repo = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const binFlag = process.argv.indexOf("--bin");
const defaultBin = [join(repo, "target/debug/monocode"), join(repo, "src-tauri/target/debug/monocode")].find(
  (path) => existsSync(path),
);
const bin = binFlag > 0 ? resolve(process.argv[binFlag + 1]) : (defaultBin ?? join(repo, "target/debug/monocode"));
if (!existsSync(bin)) throw new Error(`No CLI binary at ${bin}`);

const appData = mkdtempSync(join(tmpdir(), "monocode-cli-e2e-"));
const parent = join(appData, "projects");
const env = {
  ...process.env,
  PATH: [join(repo, "tests/fake-agent/bin"), process.env.PATH].join(delimiter),
  MONOCODE_APP_DATA_DIR: appData,
  FAKE_AGENT_SPEED: "1",
  // Debug builds only: the engine the CLI starts puts this PATH (fake agents
  // first) ahead of the login shell's, so no real, billed turn can run.
  MONOCODE_SMOKE: "cli-e2e",
  MONOCODE_FAKE_AGENTS: join(repo, "tests/fake-agent/bin"),
};
delete env.MONOCODE_CLI_NO_START;

const outputs = [];
const failures = [];
const timings = {};
function cli(args, extraEnv = {}, input) {
  const started = performance.now();
  const done = spawnSync(bin, args, { env: { ...env, ...extraEnv }, encoding: "utf8", input, timeout: 180_000 });
  const ms = Math.round(performance.now() - started);
  outputs.push(done.stdout ?? "", done.stderr ?? "");
  let json;
  try {
    json = JSON.parse((done.stdout ?? "").trim().split("\n").pop() ?? "");
  } catch {
    json = undefined;
  }
  return { code: done.status, stdout: done.stdout ?? "", stderr: done.stderr ?? "", json, ms };
}
function check(name, ok, detail = "") {
  console.log(`${ok ? "ok  " : "FAIL"} ${name}${detail ? ` (${detail})` : ""}`);
  if (!ok) failures.push(name);
}
const waitedOut = (text) => { try { return JSON.parse(text.trim().split("\n").pop()); } catch { return {}; } };
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];

try {
  const off = cli(["projects", "list", "--json"], { MONOCODE_CLI_NO_START: "1" });
  check("engine off with MONOCODE_CLI_NO_START exits 4", off.code === 4 && off.json?.code === "engine", `${off.code} ${off.stdout.trim()}`);

  const help = cli(["sessions", "start", "--help"]);
  check("sessions start --help", help.code === 0 && help.stdout.includes("Usage: monocode sessions start"));
  check("help starts no engine", !existsSync(join(appData, "engine", "running.json")));

  const topHelp = cli(["--help"]);
  check(
    "monocode --help exits 0 with usage (no GUI)",
    topHelp.code === 0 && topHelp.stdout.includes("Usage: monocode") && topHelp.ms < 2000,
    `${topHelp.code} ${topHelp.ms} ms`,
  );
  check("top-level --help starts no engine", !existsSync(join(appData, "engine", "running.json")));

  const bad = cli(["cli", "teleport", "--json"]);
  check("unknown command exits 2", bad.code === 2 && bad.json?.ok === false && bad.json?.code === "usage");

  const created = cli(["projects", "create", "demo", "--parent", parent, "--json"]);
  check("projects create starts the engine and makes the project", created.code === 0 && created.json?.ok && created.json.result.name === "demo", `${created.ms} ms ${created.stdout.trim()} ${created.stderr.trim()}`);
  timings["projects create (cold engine)"] = created.ms;
  check("the folder exists", existsSync(join(parent, "demo")));
  check("running.json written by the engine", existsSync(join(appData, "engine", "running.json")));

  const again = cli(["projects", "create", "demo", "--parent", parent, "--json"]);
  check("an existing folder is refused", again.code === 1 && /already exists/.test(again.json?.error ?? ""));

  const modelCatalog = cli(["models", "list", "--json"]);
  check(
    "models list --json returns models object",
    modelCatalog.code === 0 &&
      modelCatalog.json?.ok === true &&
      modelCatalog.json?.result?.models &&
      typeof modelCatalog.json.result.models === "object",
    modelCatalog.stdout.trim().slice(0, 200),
  );

  const lists = [];
  for (let i = 0; i < 5; i++) lists.push(cli(["projects", "list", "--json"]));
  const listed = lists.at(-1);
  check("projects list shows it as made by the CLI", listed.json?.result?.some((p) => p.name === "demo" && p.origin === "cli"));
  timings["projects list --json (median of 5)"] = median(lists.map((r) => r.ms));
  check("projects list under 300 ms", timings["projects list --json (median of 5)"] < 300, `${timings["projects list --json (median of 5)"]} ms`);

  const setMode = cli(["settings", "set", "sessions.mode", "full-access", "--json"]);
  check("settings set", setMode.code === 0 && setMode.json?.ok);
  const got = cli(["settings", "get", "sessions.mode", "--json"]);
  check("settings get", got.json?.result?.value === "full-access", got.stdout.trim());
  const badKey = cli(["settings", "get", "theme", "--json"]);
  check("unknown setting exits 3", badKey.code === 3);

  const quick = cli(["sessions", "start", "--project", "demo", "--harness", "codex", "--prompt", "quick start", "--json"]);
  timings["sessions start (no wait)"] = quick.ms;
  check("sessions start returns", quick.code === 0 && typeof quick.json?.result?.sessionId === "string", `${quick.ms} ms ${quick.stdout.trim()} ${quick.stderr.trim()}`);
  check("sessions start under 1 s", quick.ms < 1000, `${quick.ms} ms`);

  // Bug 5: a folder the app opened (not known to the engine) resolves by
  // realpath, through a symlink and a trailing slash, to one project.
  const outside = join(appData, "opened-by-app");
  mkdirSync(outside);
  const link = join(appData, "opened-link");
  symlinkSync(outside, link);
  const viaLink = cli(["sessions", "start", "--project", `${link}/`, "--harness", "codex", "--prompt", "via link", "--json"]);
  const viaReal = cli(["sessions", "start", "--project", outside, "--harness", "codex", "--prompt", "via real", "--json"]);
  check("sessions start opens an app-opened folder", viaLink.code === 0 && viaReal.code === 0, `${viaLink.stdout.trim()} ${viaLink.stderr.trim()}`);
  const real = realpathSync(outside);
  const matching = (cli(["projects", "list", "--json"]).json?.result ?? []).filter((p) => p.cwd === real);
  check("an app-opened folder is one project by realpath", matching.length === 1, JSON.stringify(matching));

  const started = cli(["sessions", "start", "--project", "demo", "--harness", "codex", "--prompt", "hello from the cli", "--title", "CLI hello", "--wait", "--timeout", "120", "--json"]);
  const id = started.json?.result?.sessionId;
  check("sessions start --wait runs the fake turn", started.code === 0 && started.json.result.status === "idle" && /You said: hello from the cli/.test(started.json.result.reply ?? ""), `${started.ms} ms ${started.stdout.trim().slice(0, 300)} ${started.stderr.trim().slice(0, 300)}`);
  check("the session uses the mode from settings", started.json?.result?.mode === "full-access");

  const sessionLists = [];
  for (let i = 0; i < 5; i++) sessionLists.push(cli(["sessions", "list", "--project", "demo", "--json"]));
  timings["sessions list --json (median of 5)"] = median(sessionLists.map((r) => r.ms));
  check("sessions list has both", sessionLists.at(-1).json?.result?.length === 2);
  check("sessions list under 300 ms", timings["sessions list --json (median of 5)"] < 300, `${timings["sessions list --json (median of 5)"]} ms`);

  const sent = cli(["sessions", "send", id ?? "missing", "--prompt", "-", "--wait", "--json"], {}, "second turn\n");
  check("sessions send --wait with the prompt on stdin", sent.code === 0 && /You said: second turn/.test(sent.json?.result?.reply ?? ""), sent.stdout.trim().slice(0, 300));

  const shown = cli(["sessions", "show", id ?? "missing", "--json"]);
  check("sessions show has both turns", shown.json?.result?.messages?.filter((m) => m.role === "user").length === 2);
  const human = cli(["sessions", "show", id ?? "missing"]);
  check("human output names the title", human.code === 0 && human.stdout.includes("CLI hello"));

  const stopIdle = cli(["sessions", "stop", id ?? "missing", "--json"]);
  check("stop on an idle session is a no-op", stopIdle.code === 0 && stopIdle.json?.result?.stopped === false);

  const long = cli(["sessions", "start", "--project", "demo", "--harness", "codex", "--prompt", "[[fake:long secs=30]] long one", "--json"]);
  const longId = long.json?.result?.sessionId;
  const stopped = cli(["sessions", "stop", longId ?? "missing", "--json"]);
  check("stop cancels a running turn", stopped.code === 0 && stopped.json?.result?.stopped === true, stopped.stdout.trim());

  // A waiting start must fail, not pass, when the turn is cancelled under it.
  const waiter = spawn(bin, ["sessions", "start", "--project", "demo", "--harness", "codex", "--prompt", "[[fake:long secs=30]] wait then stop", "--wait", "--timeout", "60", "--json"], { env });
  let waiterOut = "";
  waiter.stdout.on("data", (chunk) => { waiterOut += chunk; });
  const waiterExit = new Promise((done) => waiter.on("close", done));
  let waitedId;
  for (let i = 0; i < 40 && !waitedId; i++) {
    await new Promise((done) => setTimeout(done, 250));
    const all = cli(["sessions", "list", "--json"]);
    waitedId = all.json?.result?.find((row) => row.title?.startsWith("[[fake:long secs=30]] wait"))?.id;
  }
  cli(["sessions", "stop", waitedId ?? "missing", "--json"]);
  const waitedCode = await waiterExit;
  check("--wait on a cancelled turn exits non-zero", waitedCode !== 0 && waitedOut(waiterOut).ok === false, `${waitedCode} ${waiterOut.trim().slice(0, 200)}`);

  const ghost = cli(["projects", "show", "ghost", "--json"]);
  check("unknown project exits 3", ghost.code === 3 && ghost.json?.code === "not_found");
  const ghostSession = cli(["sessions", "show", "no-such-session", "--json"]);
  check("unknown session exits 3", ghostSession.code === 3);

  const credential = JSON.parse(readFileSync(join(appData, "engine", "app-credential.json"), "utf8"));
  const logs = readdirSync(join(appData, "engine")).filter((name) => name.endsWith(".log"))
    .map((name) => readFileSync(join(appData, "engine", name), "utf8"));
  const leaked = [...outputs, ...logs].some((text) => text.includes(credential.token));
  check("no token in any output or engine log", !leaked);
} finally {
  const host = join(repo, "build/host/monocode-host.mjs");
  spawnSync(process.execPath, [host, "stop", "--data-dir", join(appData, "engine")], { env, encoding: "utf8", timeout: 30_000 });
  rmSync(appData, { recursive: true, force: true });
}

console.log(JSON.stringify({ timings, load: loadavg().map((value) => Number(value.toFixed(2))) }));
if (failures.length) {
  console.error(`${failures.length} check(s) failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("cli-e2e: all checks passed");

#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { delimiter, dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  expandHub,
  expandTemplate,
  removeSmokeWorktrees,
  serveHostSteps,
  setupProject,
  routeMcpSteps,
  mergeMcpResults,
} from "./smoke-host.mjs";
import {
  assertSmokeDataPath,
  defaultOutDir,
  expandRepo,
  killTimeoutMs,
  openCodeFolders,
  parseSmokeArgs,
  smokeAppPaths,
  smokeDataPaths,
  smokeTauriConfigOverride,
  realTauriConfigOverride,
  REAL_AGENT_NAMES,
  REAL_PRODUCT,
} from "./smoke-lib.mjs";
import { existsSync, mkdtempSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { leftoverEnginePids, resolveSmokeExitCode } from "./lib/smokeExit.mjs";

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

function run(command, args, options = {}) {
  return new Promise((resolvePromise, reject) => {
    const child = spawn(command, args, {
      stdio: "inherit",
      ...options,
    });
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) resolvePromise();
      else reject(new Error(`${command} exited with code ${code}`));
    });
  });
}

/** A killed app (`quit` with `kill`) leaves its engine running: stop it by pid. */
function stopLeftoverEngines() {
  let ps;
  try {
    ps = execFileSync("ps", ["-axo", "pid=,ppid=,command="], { encoding: "utf8" });
  } catch {
    return;
  }
  const pids = leftoverEnginePids(ps, {
    enginePath: join(repoRoot, "build/host/monocode-host.mjs"),
    dataDirs: smokeDataPaths(),
  });
  for (const pid of pids) {
    try {
      process.kill(pid, "SIGTERM");
    } catch {
      // Already gone.
    }
  }
}

function parseScript(text) {
  const parsed = JSON.parse(text);
  if (!parsed?.name || typeof parsed.name !== "string") {
    throw new Error("script must include a string name");
  }
  return parsed;
}

/** Where a run records its temp project, so a later script can reopen it. */
function projectRecord(scriptName) {
  return join(dirname(defaultOutDir(scriptName)), "project.path");
}

/** `"project": {"from": "<script name>"}` reuses that script's last temp project. */
async function reusedProject(scriptName) {
  if (typeof scriptName !== "string" || !/^[\w.-]+$/.test(scriptName)) {
    throw new Error("project.from must be a script name");
  }
  const path = (await readFile(projectRecord(scriptName), "utf8")).trim();
  if (!isAbsolute(path)) {
    throw new Error(`no temp project recorded for ${scriptName}`);
  }
  return path;
}

/** Reads the script; a `project` field gets a fresh temp folder for {{project}}. */
async function loadScript(scriptPath) {
  const raw = expandRepo(await readFile(scriptPath, "utf8"), repoRoot);
  const first = parseScript(raw);
  if (!first.project) {
    return { script: parseScript(expandTemplate(raw, { appData: smokeDataPaths()[0] })), project: null };
  }
  const spec = expandHub(first.project);
  const project = spec.from ? await reusedProject(spec.from) : setupProject(spec);
  if (/["\\]/.test(project)) {
    throw new Error(`project path cannot hold quotes or backslashes: ${project}`);
  }
  return {
    // {{appData}} is the smoke app's data folder, e.g. for its operator policy.
    script: parseScript(
      expandTemplate(raw, { project, appData: smokeDataPaths()[0] }),
    ),
    project,
  };
}

function summarizeResult(result) {
  const lines = [`${result.name}: ${result.ok ? "PASS" : "FAIL"}`];
  for (const step of result.steps ?? []) {
    const detail = step.error ? ` — ${step.error}` : "";
    lines.push(
      `  step ${step.i} ${step.do}: ${step.ok ? "ok" : "fail"} (${step.ms} ms)${detail}`,
    );
  }
  if (result.marks) {
    for (const [name, ms] of Object.entries(result.marks)) {
      lines.push(`  mark ${name}: ${ms} ms`);
    }
  }
  if (result.timings) {
    for (const [name, ms] of Object.entries(result.timings)) {
      lines.push(`  timing ${name}: ${ms} ms`);
    }
  }
  if (result.rss) {
    for (const [name, bytes] of Object.entries(result.rss)) {
      lines.push(`  rss ${name}: ${bytes}`);
    }
  }
  for (const shot of result.snapshots ?? []) {
    lines.push(`  snapshot: ${shot}`);
  }
  return lines.join("\n");
}

async function main() {
  const { scriptPath, outDir: outOverride, noBuild, keepData, realAgents, project: realProject } = parseSmokeArgs(
    process.argv.slice(2),
  );
  const absScript = resolve(scriptPath);
  const loaded = realAgents
    ? realScript(await readFile(absScript, "utf8"), resolve(realProject))
    : await loadScript(absScript);
  const { script: loadedScript, project } = loaded;
  // Scripts that need the real CLIs are skipped in hermetic (fake-agent) runs,
  // so they never count as failures there.
  if (loadedScript.realAgentsOnly && !realAgents) {
    console.log(`${loadedScript.name}: SKIP (needs --real-agents)`);
    process.exit(0);
  }
  const { realAgentsOnly: _realOnly, realOpenCode, ...input } = loadedScript;
  const openCode = realOpenCode && !realAgents ? realOpenCodePath(loadedScript) : null;
  if (realOpenCode && !realAgents && !openCode) {
    console.log(`${loadedScript.name}: SKIP (needs OpenCode, here or in SMOKE_OPENCODE)`);
    process.exit(0);
  }
  const routed = routeMcpSteps(input);
  const { script } = routed;
  const outDir = resolve(
    outOverride ?? defaultOutDir(script.name),
  );
  if (!isAbsolute(outDir)) {
    throw new Error(`output directory must be absolute: ${outDir}`);
  }
  await mkdir(outDir, { recursive: true });
  // The fake gh counts views and starts its clock here. A run starts both afresh.
  await rm(join(outDir, "fake-gh-calls.json"), { force: true });
  if (project && !realAgents) {
    await writeFile(projectRecord(script.name), `${project}\n`);
  }
  // The app reads the script itself, so it gets the copy with {{repo}} filled in.
  const appScript = join(outDir, "script.json");
  await writeFile(appScript, JSON.stringify(script, null, 2));

  if (!noBuild && realAgents) {
    // Own target dir: never rebuild the binary a parallel smoke run is using.
    await run("npm", ["run", "host:build"], { cwd: repoRoot });
    await run("npx", ["tauri", "build", "--debug", "--bundles", "app", "--config", realTauriConfigOverride()], {
      cwd: repoRoot,
      env: { ...process.env, CARGO_TARGET_DIR: realTargetDir() },
    });
  } else if (!noBuild) {
    // Debug builds start the background engine from build/host, which
    // `tauri build` does not rebuild; without this a smoke runs a stale engine.
    await run("npm", ["run", "host:build"], { cwd: repoRoot });
    await run(
      "npx",
      [
        "tauri",
        "build",
        "--debug",
        "--bundles",
        "app",
        "--config",
        smokeTauriConfigOverride(),
      ],
      { cwd: repoRoot },
    );
  }

  if (!keepData && !realAgents) {
    stopLeftoverEngines();
    // Here, not after the run: a later script may reopen this run's chats.
    removeSmokeWorktrees(smokeDataPaths()[0], repoRoot);
    for (const path of smokeDataPaths()) {
      assertSmokeDataPath(path);
      await rm(path, { recursive: true, force: true });
    }
  }

  const { executable } = realAgents
    ? { executable: join(realTargetDir(), "debug/bundle/macos", `${REAL_PRODUCT}.app`, "Contents/MacOS/monocode") }
    : smokeAppPaths(repoRoot);
  const timeoutMs = Number(script.timeoutMs) > 0 ? Number(script.timeoutMs) : 120_000;
  // The background engine finds agents on PATH, so the fake agents must come
  // first or a smoke run would start a real, billed agent.
  const fakeBin = join(repoRoot, "tests", "fake-agent", "bin");
  const fakeAgents = realAgents ? realAgentDir() : openCode ? agentDirWithOpenCode(fakeBin, openCode) : fakeBin;
  const env = {
    // The real OpenCode would use, and pay with, the keys in this shell.
    ...Object.fromEntries(
      Object.entries(process.env).filter(([name]) => !openCode || !/_(API_KEY|TOKEN)$/.test(name)),
    ),
    ...openCodeFolders({ ...process.env, ...script.env }, project, keepData && !realAgents),
    ...(script.env && typeof script.env === "object" ? script.env : {}),
    PATH: realAgents ? process.env.PATH : [fakeAgents, process.env.PATH].filter(Boolean).join(delimiter),
    MONOCODE_SMOKE: appScript,
    MONOCODE_FAKE_AGENTS: fakeAgents,
    MONOCODE_SMOKE_OUT: outDir,
  };

  if (process.platform === "darwin" && screenLocked()) {
    console.warn("smoke: the screen is locked; the app window is hidden, so frame-driven checks (PDF pages, slides) will not run");
  }

  const host = realAgents ? null : serveHostSteps(outDir, {
    project, executable, appData: smokeDataPaths()[0], mcpSteps: routed.mcpSteps,
  });
  const outcome = await new Promise((resolvePromise) => {
    // With a temp project the app opens that folder, not the repo.
    const child = spawn(executable, [], {
      env,
      stdio: "inherit",
      ...(project ? { cwd: project } : {}),
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolvePromise({ code: 124, signal: null });
    }, killTimeoutMs(timeoutMs));
    child.on("close", (code, signal) => {
      clearTimeout(timer);
      resolvePromise({ code, signal });
    });
    child.on("error", () => {
      clearTimeout(timer);
      resolvePromise({ code: 1, signal: null });
    });
  });

  host?.stop();
  const resultPath = join(outDir, "result.json");
  let result;
  let resultLoaded = false;
  try {
    result = mergeMcpResults(JSON.parse(await readFile(resultPath, "utf8")), routed.mcpSteps, host?.marks);
    await writeFile(resultPath, JSON.stringify(result, null, 2));
    resultLoaded = true;
  } catch {
    result = undefined;
  }
  const exitCode = resolveSmokeExitCode({ script, ...outcome, result });
  // After a kill the engine stays for the part that reopens, as after a real crash.
  if (!realAgents && !(outcome.signal === "SIGKILL" || outcome.code === 137)) {
    stopLeftoverEngines();
  }
  const summary = resultLoaded
    ? summarizeResult(result)
    : `smoke run finished with code ${exitCode} (no result at ${resultPath})`;
  console.log(summary);
  process.exit(exitCode);
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
});

/** macOS: true while the login session's screen is locked. */
function screenLocked() {
  try {
    const out = execFileSync("ioreg", ["-n", "Root", "-d1"], { encoding: "utf8" });
    return /"CGSSessionScreenIsLocked"=Yes/.test(out);
  } catch {
    return false;
  }
}

/** Build output for --real-agents, apart from the smoke build in target/. */
function realTargetDir() {
  return process.env.MONOCODE_REAL_TARGET ?? resolve(repoRoot, "..", "scratch-realtest-target");
}

/** --real-agents: the script's {{project}} is the given scratch folder. */
function realScript(raw, project) {
  if (!project.includes("scratch-realtest") || !existsSync(project)) {
    throw new Error(`--real-agents needs an existing scratch-realtest folder: ${project}`);
  }
  const text = expandRepo(raw, repoRoot);
  return { script: parseScript(expandTemplate(text, { project, appData: "" })), project };
}

/** For `realOpenCode` scripts: OpenCode itself costs nothing to start, but it
 * must keep its keys and settings in the run's own folders. */
function realOpenCodePath(script) {
  for (const name of ["XDG_DATA_HOME", "XDG_CONFIG_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME"]) {
    if (!script.env?.[name]) {
      throw new Error(`realOpenCode needs its own ${name} in the script's env`);
    }
  }
  return process.env.SMOKE_OPENCODE || commandPath("opencode");
}

/** The fake agents plus the real OpenCode, in one folder. */
function agentDirWithOpenCode(fakeBin, openCode) {
  const dir = mkdtempSync(join(tmpdir(), "monocode-smoke-agents-"));
  for (const name of readdirSync(fakeBin)) {
    if (name === "opencode") {
      continue;
    }
    // The fakes find their scripts next to themselves, so no links.
    writeFileSync(join(dir, name), `#!/bin/sh\nexec "${join(fakeBin, name)}" "$@"\n`, { mode: 0o755 });
  }
  symlinkSync(openCode, join(dir, "opencode"));
  return dir;
}

function commandPath(name) {
  try {
    const path = execFileSync("/bin/zsh", ["-lc", `command -v ${name}`], { encoding: "utf8" }).trim();
    return path.startsWith("/") ? path : "";
  } catch {
    return "";
  }
}

/** A folder of links to the real agent CLIs, used in place of the fakes. */
function realAgentDir() {
  const dir = mkdtempSync(join(tmpdir(), "monocode-real-agents-"));
  for (const name of REAL_AGENT_NAMES) {
    const target = commandPath(name);
    if (target) {
      symlinkSync(target, join(dir, name));
    }
  }
  return dir;
}

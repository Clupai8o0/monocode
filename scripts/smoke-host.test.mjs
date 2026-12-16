import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  expandTemplate,
  globToRegExp,
  parseWorktreeList,
  resolveGlob,
  resolveWorktree,
  routeMcpSteps,
  cliTimeout,
  killEngineStep,
  runCliStep,
  runHostStep,
  serveHostSteps,
  setupProject,
} from "./smoke-host.mjs";

const git = (cwd, ...args) =>
  spawnSync("git", args, { cwd, encoding: "utf8" });

test("expandTemplate fills every placeholder", () => {
  assert.equal(
    expandTemplate("{{project}}/a {{project}}/b {{x}}", { project: "/p" }),
    "/p/a /p/b {{x}}",
  );
});

test("globToRegExp keeps * inside one folder and ** across folders", () => {
  assert.ok(globToRegExp("/a/*.txt").test("/a/b.txt"));
  assert.ok(!globToRegExp("/a/*.txt").test("/a/c/b.txt"));
  assert.ok(globToRegExp("/a/**/b.txt").test("/a/b.txt"));
  assert.ok(globToRegExp("/a/**/b.txt").test("/a/c/d/b.txt"));
  assert.ok(globToRegExp("/a/?.txt").test("/a/x.txt"));
  assert.ok(!globToRegExp("/a/b.txt").test("/a/bxtxt"));
});

test("parseWorktreeList lists worktree paths in order", () => {
  const text =
    "worktree /r\nHEAD abc\nbranch refs/heads/main\n\nworktree /r-w/one\nHEAD def\nbranch refs/heads/mc/one\n";
  assert.deepEqual(parseWorktreeList(text), ["/r", "/r-w/one"]);
});

test("setupProject writes files, .gitignore and a first commit", () => {
  const dir = setupProject({
    git: true,
    files: { "a.txt": "one\n", "sub/b.txt": "two\n" },
    ignore: ["*.log"],
  });
  assert.equal(readFileSync(join(dir, "sub/b.txt"), "utf8"), "two\n");
  assert.equal(readFileSync(join(dir, ".gitignore"), "utf8"), "*.log\n");
  assert.equal(git(dir, "branch", "--show-current").stdout.trim(), "main");
  assert.equal(git(dir, "log", "--format=%s").stdout.trim(), "init");
  assert.equal(git(dir, "status", "--porcelain").stdout, "");
});

test("setupProject refuses files outside the folder", () => {
  assert.throws(() => setupProject({ files: { "../x": "no" } }), /escapes/);
});

test("resolveGlob finds matches and plain paths", () => {
  const dir = setupProject({ files: { "a.txt": "1", "d/b.txt": "2" } });
  assert.deepEqual(resolveGlob(`${dir}/*.txt`), [`${dir}/a.txt`]);
  assert.deepEqual(resolveGlob(`${dir}/**/b.txt`), [`${dir}/d/b.txt`]);
  assert.deepEqual(resolveGlob(`${dir}/a.txt`), [`${dir}/a.txt`]);
  assert.deepEqual(resolveGlob(`${dir}/nope.txt`), []);
  assert.deepEqual(resolveGlob(`${dir}/nope/*.txt`), []);
});

test("file step checks bytes, absence and times out in plain words", async () => {
  const project = setupProject({ files: { "a.txt": "one\n" } });
  const run = (step) => runHostStep({ timeout: 100, ...step }, { project });
  assert.deepEqual(
    await run({ do: "file", path: "{{project}}/a.txt", equals: "one\n" }),
    { ok: true },
  );
  const wrong = await run({ do: "file", path: "{{project}}/a.txt", equals: "x" });
  assert.equal(wrong.ok, false);
  assert.match(wrong.error, /wanted "x"/);
  assert.equal((await run({ do: "file", path: "{{project}}/z.txt", missing: true })).ok, true);
  assert.equal((await run({ do: "file", path: "{{project}}/a.txt", missing: true })).ok, false);
  assert.equal((await run({ do: "file", path: "{{project}}/*.txt", equals: "one\n" })).ok, true);
});

test("file step polls until a late write lands", async () => {
  const project = setupProject({ files: {} });
  setTimeout(() => writeFileSync(join(project, "late.txt"), "hi"), 150);
  const result = await runHostStep(
    { do: "file", path: "{{project}}/late.txt", equals: "hi", timeout: 2000 },
    { project },
  );
  assert.equal(result.ok, true);
});

test("worktree and git steps follow the newest non-main worktree", async () => {
  const project = setupProject({ git: true, files: { "a.txt": "one\n" } });
  const wt = join(`${project}-worktrees`, "chat");
  mkdirSync(dirname(wt), { recursive: true });
  assert.equal(git(project, "worktree", "add", "-b", "mc/chat", wt).status, 0);
  writeFileSync(join(wt, "a.txt"), "two\n");
  assert.equal(resolveWorktree(project), readRealpath(wt));
  const run = (step) => runHostStep({ timeout: 100, ...step }, { project });
  assert.equal(
    (await run({ do: "file", path: "{{worktree}}/a.txt", equals: "two\n" })).ok,
    true,
  );
  assert.equal(
    (await run({ do: "git", args: ["branch", "--show-current"], cwd: "{{worktree}}", expect: "mc/chat" })).ok,
    true,
  );
  assert.equal(
    (await run({ do: "git", args: ["branch", "--show-current"], cwd: "{{worktree}}", expectNot: "mc/" })).ok,
    false,
  );
  assert.equal((await run({ do: "git", args: ["nonsense"] })).ok, false);
});

test("resolveWorktree says so when there is none", () => {
  const project = setupProject({ git: true, files: { "a.txt": "1" } });
  assert.throws(() => resolveWorktree(project), /no worktree found/);
});

test("serveHostSteps answers request files", async () => {
  const project = setupProject({ files: { "a.txt": "one\n" } });
  const out = setupProject({ files: {} });
  const server = serveHostSteps(out, { project });
  try {
    writeFileSync(
      join(out, "host-3-7.req.json"),
      JSON.stringify({ do: "file", path: "{{project}}/a.txt", equals: "one\n" }),
    );
    let reply = null;
    for (let i = 0; i < 60 && !reply; i += 1) {
      await new Promise((done) => setTimeout(done, 50));
      try {
        reply = JSON.parse(readFileSync(join(out, "host-3-7.res.json"), "utf8"));
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
    }
    assert.deepEqual(reply, { ok: true });
  } finally {
    server.stop();
  }
});

function readRealpath(path) {
  return spawnSync("realpath", [path], { encoding: "utf8" }).stdout.trim();
}

test("cli steps route through a write step, also inside measure", () => {
  const { script, mcpSteps } = routeMcpSteps({
    steps: [
      { do: "cli", args: ["projects", "list"], name: "list" },
      { do: "measure", name: "shown", text: "demo", action: { do: "cli", args: ["projects", "create", "demo"] } },
    ],
  });
  assert.deepEqual(script.steps[0], { do: "write", path: "monocode-cli-step:0", delete: true });
  assert.deepEqual(script.steps[1].action, { do: "write", path: "monocode-cli-step:1.action", delete: true });
  assert.equal(mcpSteps.get("monocode-cli-step:1.action").args[2], "demo");
  assert.throws(() => routeMcpSteps({ steps: [{ do: "cli" }] }), /args/);
});

test("cli steps run the binary with the smoke app data and check output", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-cli-"));
  const bin = join(dir, "fake-cli.sh");
  writeFileSync(bin, '#!/bin/sh\necho "data=$MONOCODE_APP_DATA_DIR args=$*"\n[ "$1" = fail ] && exit 3\nexit 0\n');
  chmodSync(bin, 0o755);
  const context = { executable: bin, appData: dir };
  const ok = await runHostStep({ do: "cli", args: ["projects", "list"], expect: "args=projects list", name: "c" }, context);
  assert.equal(ok.ok, true, ok.error);
  assert.equal(typeof ok.marks.c, "number");
  const wrong = await runHostStep({ do: "cli", args: ["x"], expect: "nope" }, context);
  assert.match(wrong.error, /lacks/);
  const code = await runHostStep({ do: "cli", args: ["fail"], expectCode: 3 }, context);
  assert.equal(code.ok, true, code.error);
  const badCode = await runHostStep({ do: "cli", args: ["fail"] }, context);
  assert.match(badCode.error, /exit 3/);
  rmSync(dir, { recursive: true, force: true });
});

test("a cli step with `until` runs again until it passes", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-cli-until-"));
  const counter = join(dir, "n");
  const script = `n=$(cat '${counter}' 2>/dev/null || echo 0); n=$((n+1)); echo $n > '${counter}'; [ $n -ge 3 ] && echo ready`;
  const context = { executable: "/bin/sh", appData: dir };
  const once = await runCliStep({ args: ["-c", script], expect: "ready" }, context);
  assert.equal(once.ok, false);
  const waited = await runCliStep({ name: "up", args: ["-c", script], expect: "ready", until: 5000 }, context);
  assert.equal(waited.ok, true);
  assert.equal(readFileSync(counter, "utf8").trim(), "3");
  assert.ok(waited.marks.up >= 0);
  rmSync(dir, { recursive: true, force: true });
});

test("killEngine kills the pid in the smoke app's running.json", async () => {
  const dir = mkdtempSync(join(tmpdir(), "smoke-kill-engine-"));
  mkdirSync(join(dir, "engine"));
  // Only a process whose command line is the host bundle serving this data
  // dir is killed; a stale pid reused by anything else is left alone.
  const other = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(join(dir, "engine", "running.json"), JSON.stringify({ pid: other.pid, port: 1 }));
  await new Promise((done) => setTimeout(done, 100));
  assert.equal(killEngineStep({ appData: dir }).ok, false);
  other.kill("SIGKILL");
  const child = spawn(
    process.execPath,
    ["-e", "setInterval(() => {}, 1000)", "monocode-host", "serve", "--data-dir", join(dir, "engine"), "--port", "1"],
    { stdio: "ignore" },
  );
  writeFileSync(join(dir, "engine", "running.json"), JSON.stringify({ pid: child.pid, port: 1 }));
  await new Promise((done) => setTimeout(done, 100));
  const exited = new Promise((done) => child.on("exit", (_code, signal) => done(signal)));
  assert.deepEqual(killEngineStep({ appData: dir }), { ok: true });
  assert.equal(await exited, "SIGKILL");
  rmSync(join(dir, "engine", "running.json"));
  assert.equal(killEngineStep({ appData: dir }).ok, false);
  rmSync(dir, { recursive: true, force: true });
});

test("a cli step with `until` stops a hung try at the deadline", async () => {
  const started = Date.now();
  const result = await runCliStep(
    { args: ["-c", "sleep 5; echo ready"], until: 300, name: "slow" },
    { executable: "/bin/sh", appData: tmpdir() },
  );
  assert.equal(result.ok, false);
  assert.ok(Date.now() - started < 2000, `took ${Date.now() - started} ms`);
});

test("a cli step's timeout is its own, capped by the deadline and never 0", () => {
  assert.equal(cliTimeout(undefined, undefined), 60_000);
  assert.equal(cliTimeout(0, undefined), undefined);
  assert.equal(cliTimeout(0, 500), 500);
  assert.equal(cliTimeout(5_000, 200), 200);
  assert.equal(cliTimeout(5_000, 0), 1);
});

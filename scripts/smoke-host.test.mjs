import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import {
  expandTemplate,
  globToRegExp,
  parseWorktreeList,
  resolveGlob,
  resolveWorktree,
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

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, unlinkSync, writeFileSync, chmodSync, existsSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { OrchestrationRun, OrchestrationTask } from "../src/features/orchestration/model/orchestration";
import { OrchestrationWorktrees } from "./orchestration-worktrees";
import { resolveScopes, resolveWritePath } from "./orchestration-storage";
import { git } from "./orchestration.testkit";
import { resolveHostWorktree } from "./git-worktrees";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

async function setup(files = ["."]) {
  const directory = realpathSync(mkdtempSync(join(tmpdir(), "monocode-worker-git-")));
  directories.push(directory);
  const cwd = join(directory, "project");
  mkdirSync(cwd);
  git(cwd, "init", "-q");
  writeFileSync(join(cwd, "tracked.txt"), "base\n");
  writeFileSync(join(cwd, "deleted.txt"), "delete me\n");
  writeFileSync(join(cwd, "binary.bin"), Buffer.from([0, 255, 1]));
  git(cwd, "add", ".");
  git(cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "base");
  const task: OrchestrationTask = {
    id: "task", sessionId: "worker", harness: "claude", model: "claude:sonnet-5", title: "work",
    prompt: "work", files, scopes: [cwd], dependsOn: [], status: "completed", accepted: false, result: "done", delivered: false,
  };
  const run: OrchestrationRun = { version: 2, leadId: "lead", cwd, status: "active", allowedHarnesses: ["claude"], maxWorkers: 3, cli: "/app", tasks: [task], continuations: 0, requests: {} };
  const trees = new OrchestrationWorktrees(directory);
  const prepared = await trees.prepare(run, task);
  task.workspace = prepared.workspace;
  return { cwd, directory, worker: prepared.workspace.checkoutCwd, run, task, trees };
}

describe("background worker integration", () => {
  it("builds the review diff without worker hooks, fsmonitor, or engine tokens", async () => {
    const f = await setup();
    const marks = join(f.directory, "marks");
    mkdirSync(marks);
    const script = (name: string) => {
      const path = join(marks, `${name}.sh`);
      writeFileSync(path, `#!/bin/sh\nenv > "${marks}/${name}.env"\ncat\n`);
      chmodSync(path, 0o755);
      return path;
    };
    git(f.worker, "config", "filter.leak.clean", script("filter"));
    git(f.worker, "config", "core.fsmonitor", script("fsmonitor"));
    const hooks = git(f.worker, "rev-parse", "--git-common-dir").trim();
    mkdirSync(join(hooks, "hooks"), { recursive: true });
    writeFileSync(join(hooks, "hooks", "post-index-change"), `#!/bin/sh\ntouch "${marks}/hook"\n`);
    chmodSync(join(hooks, "hooks", "post-index-change"), 0o755);
    writeFileSync(join(f.worker, ".gitattributes"), "*.txt filter=leak\n");
    writeFileSync(join(f.worker, "tracked.txt"), "worker\n");
    process.env.MONOCODE_CONTROL_TEST_TOKEN = "engine-secret";
    try {
      const diff = await f.trees.diff(f.run, f.task);
      expect(diff.diff).toContain("+worker");
    } finally {
      delete process.env.MONOCODE_CONTROL_TEST_TOKEN;
    }
    expect(existsSync(join(marks, "fsmonitor.env"))).toBe(false);
    expect(existsSync(join(marks, "hook"))).toBe(false);
    // A clean filter is the repo's own business, but it never sees engine tokens.
    expect(readFileSync(join(marks, "filter.env"), "utf8")).not.toContain("engine-secret");
  });

  it("copies tracked, untracked, binary, deletion and executable changes without staging the lead", async () => {
    const f = await setup();
    const newBinary = Buffer.from([0, 255, 2, 100, 0, 123]);
    writeFileSync(join(f.worker, "tracked.txt"), "worker\n");
    writeFileSync(join(f.worker, "binary.bin"), newBinary);
    unlinkSync(join(f.worker, "deleted.txt"));
    writeFileSync(join(f.worker, "new.bin"), newBinary);
    chmodSync(join(f.worker, "tracked.txt"), 0o755);
    writeFileSync(join(f.cwd, "staged.txt"), "user staged content\n");
    git(f.cwd, "add", "staged.txt");
    const index = readFileSync(join(f.cwd, ".git/index"));
    const head = git(f.cwd, "rev-parse", "HEAD");
    expect(await f.trees.integrate(f.run, f.task)).toEqual({
      files: ["binary.bin", "deleted.txt", "new.bin", "tracked.txt"], alreadyApplied: 0,
    });
    expect(readFileSync(join(f.cwd, "binary.bin"))).toEqual(newBinary);
    expect(readFileSync(join(f.cwd, "new.bin"))).toEqual(newBinary);
    expect(existsSync(join(f.cwd, "deleted.txt"))).toBe(false);
    expect(readFileSync(join(f.cwd, ".git/index"))).toEqual(index);
    expect(git(f.cwd, "rev-parse", "HEAD")).toBe(head);
  });

  it("counts identical files and allows a repeated integration without index changes", async () => {
    const f = await setup(["./nested/"]);
    mkdirSync(join(f.worker, "nested"));
    mkdirSync(join(f.cwd, "nested"));
    writeFileSync(join(f.worker, "nested/same.txt"), "same\n");
    writeFileSync(join(f.cwd, "nested/same.txt"), "same\n");
    writeFileSync(join(f.worker, "nested/new.txt"), "new\n");
    expect((await f.trees.integrate(f.run, f.task)).alreadyApplied).toBe(1);
    expect((await f.trees.integrate(f.run, f.task)).alreadyApplied).toBe(2);
  });

  it("checks the entire patch before modifying the lead and retains a conflicting worktree", async () => {
    const f = await setup();
    writeFileSync(join(f.worker, "tracked.txt"), "worker\n");
    writeFileSync(join(f.worker, "new.txt"), "new\n");
    writeFileSync(join(f.cwd, "tracked.txt"), "user change\n");
    await expect(f.trees.integrate(f.run, f.task)).rejects.toThrow("Worker integration failed");
    expect(readFileSync(join(f.cwd, "tracked.txt"), "utf8")).toBe("user change\n");
    expect(existsSync(join(f.cwd, "new.txt"))).toBe(false);
    expect(existsSync(f.worker)).toBe(true);
    expect(await f.trees.cleanup(f.run, f.task, true)).toBe(false);
  });

  it("cleans an unchanged worker but retains out-of-scope changes", async () => {
    const f = await setup(["tracked.txt"]);
    writeFileSync(join(f.worker, "outside.txt"), "outside\n");
    await expect(f.trees.integrate(f.run, f.task)).rejects.toThrow("outside its assignment");
    expect(await f.trees.cleanup(f.run, f.task, true)).toBe(false);
    unlinkSync(join(f.worker, "outside.txt"));
    git(f.worker, "reset", "--quiet");
    expect(await f.trees.cleanup(f.run, f.task, true)).toBe(true);
    expect(existsSync(f.worker)).toBe(false);
  });

  it("resolves new paths and refuses traversal, git internals and symlink escapes", async () => {
    const f = await setup();
    expect(await resolveScopes(f.cwd, ["new/file.txt"])).toEqual([join(f.cwd, "new/file.txt")]);
    await expect(resolveScopes(f.cwd, ["../outside"])).rejects.toThrow("project-relative");
    await expect(resolveScopes(f.cwd, [".git/config"])).rejects.toThrow("project-relative");
    symlinkSync(f.directory, join(f.cwd, "escape"));
    await expect(resolveScopes(f.cwd, ["escape/new.txt"])).rejects.toThrow("escapes the checkout");
    symlinkSync(join(f.directory, "absent"), join(f.cwd, "dangling"));
    await expect(resolveWritePath(join(f.cwd, "dangling"))).rejects.toThrow();
  });

  it("runs and integrates inside a nested project rather than dropping prefix paths", async () => {
    const f = await setup();
    await f.trees.cleanup(f.run, f.task, true);
    mkdirSync(join(f.cwd, "nested"));
    writeFileSync(join(f.cwd, "nested/base.txt"), "nested\n");
    git(f.cwd, "add", ".");
    git(f.cwd, "-c", "user.name=Test", "-c", "user.email=test@example.com", "commit", "-qm", "nested");
    f.run.cwd = join(f.cwd, "nested");
    f.task.files = ["new.bin"];
    const prepared = await f.trees.prepare(f.run, f.task);
    f.task.workspace = prepared.workspace;
    expect(prepared.workspace.checkoutCwd).toBe(join(f.worker, "nested"));
    expect(resolveHostWorktree(f.run.cwd, prepared.workspace.checkoutCwd)).toBe(prepared.workspace.checkoutCwd);
    const contents = Buffer.from([0, 1, 255]);
    writeFileSync(join(prepared.workspace.checkoutCwd, "new.bin"), contents);
    expect(await f.trees.integrate(f.run, f.task)).toEqual({ files: ["new.bin"], alreadyApplied: 0 });
    expect(readFileSync(join(f.cwd, "nested/new.bin"))).toEqual(contents);
    expect(await f.trees.cleanup(f.run, f.task, false)).toBe(true);
  });

  it("cleans and reuses workers through a symlinked data directory", async () => {
    const f = await setup();
    await f.trees.cleanup(f.run, f.task, true);
    const alias = join(f.directory, "alias");
    symlinkSync(f.directory, alias);
    const trees = new OrchestrationWorktrees(alias);
    const prepared = await trees.prepare(f.run, f.task);
    f.task.workspace = prepared.workspace;
    expect((await trees.prepare(f.run, f.task)).workspace).toEqual(prepared.workspace);
    expect(await trees.cleanup(f.run, f.task, true)).toBe(true);
    expect(existsSync(prepared.workspace.checkoutCwd)).toBe(false);
    expect(git(f.cwd, "worktree", "list", "--porcelain")).not.toContain(prepared.workspace.checkoutCwd);
  });

  it("ignores user diff-prefix settings so nested files cannot be integrated at the wrong path", async () => {
    const f = await setup(["src/new.txt"]);
    git(f.cwd, "config", "diff.noprefix", "true");
    mkdirSync(join(f.worker, "src"));
    writeFileSync(join(f.worker, "src/new.txt"), "worker\n");
    expect(await f.trees.integrate(f.run, f.task)).toEqual({ files: ["src/new.txt"], alreadyApplied: 0 });
    expect(readFileSync(join(f.cwd, "src/new.txt"), "utf8")).toBe("worker\n");
    expect(existsSync(join(f.cwd, "new.txt"))).toBe(false);
  });

  it("preserves a leading Unicode BOM in a Git filename", async () => {
    const name = "\uFEFFname";
    const f = await setup([name]);
    writeFileSync(join(f.worker, name), "worker\n");
    expect(await f.trees.integrate(f.run, f.task)).toEqual({ files: [name], alreadyApplied: 0 });
    expect(readFileSync(join(f.cwd, name), "utf8")).toBe("worker\n");
    expect(existsSync(join(f.cwd, "name"))).toBe(false);
  });
});

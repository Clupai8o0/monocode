import { afterEach, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createHostPath,
  hostFileDiff,
  hostGitAction,
  hostGitIndex,
  hostGitPatch,
  listHostFiles,
  readHostFile,
  searchHostContent,
  searchHostFiles,
  writeHostFile,
} from "./workspace";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0))
    rmSync(root, { recursive: true, force: true });
});

it("reports a broken Git index instead of searching ignored files", async () => {
  const root = mkdtempSync(join(tmpdir(), "monocode-broken-index-"));
  roots.push(root);
  execFileSync("git", ["init", "-q"], { cwd: root });
  writeFileSync(join(root, ".gitignore"), "private.txt\n");
  writeFileSync(join(root, "private.txt"), "ignored");
  writeFileSync(join(root, ".git", "index"), "broken");
  await expect(searchHostFiles(root, "private")).rejects.toThrow();
});

it("lists host files and rejects paths escaping the project", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-workspace-")));
  roots.push(root);
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src", "app.ts"), "source\n");
  symlinkSync(
    tmpdir(),
    join(root, "outside"),
    process.platform === "win32" ? "junction" : "dir",
  );
  expect((await listHostFiles(root, "")).map((entry) => entry.name)).toContain(
    "src",
  );
  expect(
    (await searchHostFiles(root, "app")).map((entry) => entry.path),
  ).toEqual(["src/app.ts"]);
  expect(await readHostFile(root, "src/app.ts")).toBe("source\n");
  expect(await readHostFile(root, join(root, "src", "app.ts"))).toBe(
    "source\n",
  );
  await writeHostFile(root, "src/app.ts", "source\n", "edited\n");
  expect(await readHostFile(root, "src/app.ts")).toBe("edited\n");
  expect(await searchHostContent(root, { query: "edited" })).toMatchObject({
    matches: [
      expect.objectContaining({ relative: "src/app.ts", line: 1, column: 1 }),
    ],
    truncated: false,
  });
  expect(await createHostPath(root, "src", "nested/new.ts", false)).toBe(
    "src/nested/new.ts",
  );
  expect(await readHostFile(root, "src/nested/new.ts")).toBe("");
  expect(await createHostPath(root, "", "assets", true)).toBe("assets");
  await expect(createHostPath(root, "src", "app.ts", false)).rejects.toThrow();
  await expect(
    createHostPath(root, "", "../outside.txt", false),
  ).rejects.toThrow("Invalid file name");
  await expect(createHostPath(root, "", ".git/config", false)).rejects.toThrow(
    "Invalid file name",
  );
  await expect(
    createHostPath(root, "outside", "bad.ts", false),
  ).rejects.toThrow("outside");
  await expect(
    writeHostFile(root, "src/app.ts", "source\n", "lost\n"),
  ).rejects.toThrow("changed on the host");
  await expect(listHostFiles(root, "../")).rejects.toThrow("outside");
  await expect(listHostFiles(root, "outside")).rejects.toThrow("outside");
  await expect(readHostFile(root, ".git/config")).rejects.toThrow("outside");
  expect(await hostGitIndex(root)).toMatchObject({
    branch: null,
    files: [],
    additions: 0,
    deletions: 0,
  });
});

it("reports tracked and untracked changes and commits staged files", async () => {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "monocode-workspace-git-")),
  );
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Workspace Test");
  git("config", "user.email", "workspace@example.test");
  writeFileSync(join(root, "app.ts"), "before\n");
  git("add", "--", "app.ts");
  git("commit", "-qm", "initial");
  writeFileSync(join(root, "app.ts"), "after\n");
  writeFileSync(join(root, "new.ts"), "new\n");

  const index = await hostGitIndex(root);
  expect(
    await searchHostContent(root, {
      query: "AFTER",
      include: "app.ts",
      caseSensitive: false,
    }),
  ).toMatchObject({
    matches: [
      expect.objectContaining({ relative: "app.ts", line: 1, column: 1 }),
    ],
  });
  expect(
    (
      await searchHostContent(root, {
        query: "after",
        exclude: "app.ts",
      })
    ).matches,
  ).toEqual([]);
  expect(
    (
      await searchHostContent(root, {
        query: "AFTER",
        caseSensitive: true,
      })
    ).matches,
  ).toEqual([]);
  expect(
    (
      await searchHostContent(root, {
        query: "aft",
        wholeWord: true,
      })
    ).matches,
  ).toEqual([]);
  expect(
    (
      await searchHostContent(root, {
        query: "aft.r",
        regex: true,
      })
    ).matches,
  ).toEqual([expect.objectContaining({ relative: "app.ts", line: 1 })]);
  expect(index.files).toEqual(
    expect.arrayContaining([
      expect.objectContaining({
        relative: "app.ts",
        status: "modified",
        unstaged: true,
      }),
      expect.objectContaining({
        relative: "new.ts",
        status: "untracked",
        unstaged: true,
      }),
    ]),
  );
  expect(await hostFileDiff(root, "app.ts", false)).toMatchObject({
    original: "before\n",
    current: "after\n",
  });
  await expect(hostGitAction(root, "stage", "../outside")).rejects.toThrow(
    "outside",
  );
  await hostGitAction(root, "stageAll");
  expect((await hostGitIndex(root)).files.every((file) => file.staged)).toBe(
    true,
  );
  expect(await hostFileDiff(root, "app.ts", true)).toMatchObject({
    original: "before\n",
    current: "after\n",
  });
  await hostGitAction(root, "commit", undefined, "remote commit");
  expect((await hostGitIndex(root)).files).toEqual([]);
  const remote = realpathSync.native(
    mkdtempSync(join(tmpdir(), "monocode-workspace-remote-")),
  );
  roots.push(remote);
  execFileSync("git", ["init", "--bare", "-q"], { cwd: remote });
  git("remote", "add", "origin", remote);
  git("push", "-u", "origin", "HEAD");
  writeFileSync(join(root, "app.ts"), "another change\n");
  git("add", "app.ts");
  git("commit", "-qm", "ahead");
  expect(await hostGitIndex(root)).toMatchObject({
    remote: "origin",
    ahead: 1,
    behind: 0,
  });
  writeFileSync(join(root, "app.ts"), "discard this\n");
  await hostGitAction(root, "discard", "app.ts");
  expect((await hostGitIndex(root)).files).toEqual([]);
});

it("answers what changed in one file, and nothing from outside the project", async () => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-workspace-patch-")));
  const outside = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-workspace-outside-")));
  roots.push(root, outside);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Workspace Test");
  git("config", "user.email", "workspace@example.test");
  // Before the first commit everything is new.
  writeFileSync(join(root, "app.ts"), "one\ntwo\n");
  git("add", "--", "app.ts");
  expect((await hostGitPatch(root, "app.ts")).patch).toContain("@@ -0,0 +1,2 @@\n+one\n+two\n");
  git("commit", "-qm", "initial");
  expect(await hostGitPatch(root, "app.ts")).toEqual({ path: "app.ts", patch: "" });

  // Added to the next commit or not, it is one change.
  writeFileSync(join(root, "app.ts"), "one\n2\n");
  git("add", "--", "app.ts");
  writeFileSync(join(root, "app.ts"), "one\n2\n3\n");
  expect((await hostGitPatch(root, join(root, "app.ts"))).patch).toContain("@@ -1,2 +1,3 @@\n one\n-two\n+2\n+3\n");
  rmSync(join(root, "app.ts"));
  expect((await hostGitPatch(root, "app.ts")).patch).toContain("deleted file mode");

  // Not in git's list yet, with a name git could take for a pattern.
  writeFileSync(join(root, "new[1].ts"), "new\n");
  expect((await hostGitPatch(root, "new[1].ts")).patch).toContain("@@ -0,0 +1 @@\n+new\n");
  writeFileSync(join(root, "picture.bin"), Buffer.from([0, 1, 2, 0]));
  expect(await hostGitPatch(root, "picture.bin")).toEqual({ path: "picture.bin", patch: "", binary: true });
  writeFileSync(join(root, "big.txt"), "a line\n".repeat(100_000));
  expect(await hostGitPatch(root, "big.txt")).toEqual({ path: "big.txt", patch: "", tooLarge: true });

  writeFileSync(join(outside, "secret.txt"), "secret\n");
  symlinkSync(join(outside, "secret.txt"), join(root, "link.txt"));
  symlinkSync(outside, join(root, "folder"));
  for (const path of ["../outside", "link.txt", "folder/secret.txt", ".git/config", "missing.ts"]) {
    await expect(hostGitPatch(root, path), path).rejects.toThrow();
  }
});

it("stages and unstages a folder subtree without affecting other changes", async () => {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "monocode-host-folder-")),
  );
  roots.push(root);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: root });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Workspace Test");
  git("config", "user.email", "workspace@example.test");
  git("config", "commit.gpgsign", "false");
  mkdirSync(join(root, "src/nested"), { recursive: true });
  mkdirSync(join(root, "src-other"));
  writeFileSync(join(root, "src/app.ts"), "before\n");
  writeFileSync(join(root, "src/nested/deleted.ts"), "delete me\n");
  writeFileSync(join(root, "src-other/app.ts"), "before\n");
  writeFileSync(join(root, "ready.txt"), "before\n");
  writeFileSync(join(root, ".gitignore"), "src/ignored.txt\n");
  git("add", ".");
  git("commit", "-qm", "initial");
  writeFileSync(join(root, "src/app.ts"), "after\n");
  rmSync(join(root, "src/nested"), { recursive: true });
  mkdirSync(join(root, "src/added"));
  writeFileSync(join(root, "src/added/new.ts"), "new\n");
  writeFileSync(join(root, "src/ignored.txt"), "ignored\n");
  writeFileSync(join(root, "src-other/app.ts"), "outside\n");
  writeFileSync(join(root, "ready.txt"), "ready\n");
  await hostGitAction(root, "stage", "ready.txt");

  await hostGitAction(root, "stage", "src");
  let files = (await hostGitIndex(root)).files;
  expect(files).toHaveLength(5);
  for (const file of files) {
    expect(file.staged).toBe(
      file.relative.startsWith("src/") || file.relative === "ready.txt",
    );
    expect(file.unstaged).toBe(file.relative === "src-other/app.ts");
  }

  await hostGitAction(root, "unstage", "src");
  files = (await hostGitIndex(root)).files;
  expect(files).toHaveLength(5);
  for (const file of files) {
    expect(file.staged).toBe(file.relative === "ready.txt");
    expect(file.unstaged).toBe(file.relative !== "ready.txt");
  }
  expect(await readHostFile(root, "src/app.ts")).toBe("after\n");

  // A folder can still appear in the Changes tree after it was deleted on disk.
  await hostGitAction(root, "stage", "src/nested");
  expect(
    (await hostGitIndex(root)).files.find(
      (file) => file.relative === "src/nested/deleted.ts",
    ),
  ).toMatchObject({ staged: true, unstaged: false });
  await hostGitAction(root, "unstage", "src/nested");
  expect(
    (await hostGitIndex(root)).files.find(
      (file) => file.relative === "src/nested/deleted.ts",
    ),
  ).toMatchObject({ staged: false, unstaged: true });
});

it
  .runIf(process.platform !== "win32")
  .each(["*", "folder?", "[ab]", ":(glob)*"])(
  "stages and unstages the literal folder %s without touching siblings",
  async (folder) => {
    const root = realpathSync.native(
      mkdtempSync(join(tmpdir(), "monocode-host-literal-folder-")),
    );
    roots.push(root);
    const git = (...args: string[]) =>
      execFileSync("git", args, { cwd: root, encoding: "utf8" });
    git("init", "-q");
    git("config", "core.autocrlf", "false");
    git("config", "user.name", "Workspace Test");
    git("config", "user.email", "workspace@example.test");
    git("config", "commit.gpgsign", "false");
    const inside = `${folder}/inside.txt`;
    for (const directory of [folder, "a", "folderx"])
      mkdirSync(join(root, directory));
    const tracked = [inside, "a/other.txt", "folderx/other.txt", "ready.txt"];
    for (const path of tracked) writeFileSync(join(root, path), "before\n");
    git("add", ".");
    git("commit", "-qm", "initial");
    for (const path of tracked) writeFileSync(join(root, path), "after\n");
    writeFileSync(join(root, "private.txt"), "unrelated untracked data\n");
    const stagedPaths = () =>
      git("diff", "--cached", "--name-only", "-z").split("\0").filter(Boolean);

    await hostGitAction(root, "stage", "ready.txt");
    await hostGitAction(root, "stage", folder);
    expect(stagedPaths()).toEqual([inside, "ready.txt"].sort());

    await hostGitAction(root, "unstage", folder);
    expect(stagedPaths()).toEqual(["ready.txt"]);
    expect(await readHostFile(root, inside)).toBe("after\n");
  },
);

it("stages selected host diff content without replacing the working file", async () => {
  const root = realpathSync.native(
    mkdtempSync(join(tmpdir(), "monocode-workspace-hunk-")),
  );
  roots.push(root);
  const git = (...args: string[]) =>
    execFileSync("git", args, { cwd: root, encoding: "utf8" });
  git("init", "-q");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Workspace Test");
  git("config", "user.email", "workspace@example.test");
  mkdirSync(join(root, "src"), { recursive: true });
  writeFileSync(join(root, "src/app.ts"), "one\ntwo\nthree\n");
  git("add", "src/app.ts");
  git("commit", "-qm", "initial");
  writeFileSync(join(root, "src/app.ts"), "ONE\ntwo\nTHREE\n");
  await hostGitAction(
    root,
    "stageContents",
    "src/app.ts",
    undefined,
    "ONE\ntwo\nthree\n",
  );
  expect(git("show", ":src/app.ts")).toBe("ONE\ntwo\nthree\n");
  expect(await readHostFile(root, "src/app.ts")).toBe("ONE\ntwo\nTHREE\n");
  await hostGitAction(root, "discard", "src/app.ts");
  expect(await readHostFile(root, "src/app.ts")).toBe("ONE\ntwo\nthree\n");
  expect(git("ls-files").trim()).toBe("src/app.ts");
  await expect(
    hostGitAction(root, "stageContents", "../escape", undefined, "x"),
  ).rejects.toThrow("outside");
});

/** A repository with a project in one of its folders, and a file outside of it. */
function projectInRepository() {
  const top = realpathSync.native(mkdtempSync(join(tmpdir(), "monocode-workspace-sub-")));
  roots.push(top);
  const git = (...args: string[]) => execFileSync("git", args, { cwd: top, encoding: "utf8" });
  git("init", "-q", "-b", "main");
  git("config", "core.autocrlf", "false");
  git("config", "user.name", "Workspace Test");
  git("config", "user.email", "workspace@example.test");
  const root = join(top, "apps", "web");
  mkdirSync(root, { recursive: true });
  writeFileSync(join(root, "app.ts"), "one\ntwo\n");
  writeFileSync(join(top, "other.ts"), "other\n");
  git("add", "-A");
  git("commit", "-qm", "initial");
  return { top, root, git };
}

it("keeps to the project when it is a folder within a repository", async () => {
  const { top, root, git } = projectInRepository();
  writeFileSync(join(root, "app.ts"), "one\n2\n");
  writeFileSync(join(root, "new.ts"), "new\n");
  writeFileSync(join(top, "other.ts"), "changed\n");
  writeFileSync(join(top, "staged.ts"), "staged\n");
  git("add", "staged.ts");

  const index = await hostGitIndex(root);
  expect(index.files).toEqual([
    expect.objectContaining({ relative: "app.ts", status: "modified", additions: 1, deletions: 1 }),
    expect.objectContaining({ relative: "new.ts", status: "untracked", additions: 1 }),
  ]);
  expect((await hostGitPatch(root, "app.ts")).patch).toContain("-two\n+2\n");
  expect(await hostFileDiff(root, "app.ts", false)).toMatchObject({ original: "one\ntwo\n", current: "one\n2\n" });

  await hostGitAction(root, "stageContents", "app.ts", undefined, "one\nhalf\n");
  expect(git("show", ":apps/web/app.ts")).toBe("one\nhalf\n");
  expect(await hostFileDiff(root, "app.ts", true)).toMatchObject({ original: "one\ntwo\n", current: "one\nhalf\n" });

  await hostGitAction(root, "commitAll", undefined, "The project's own", (await hostGitIndex(root)).stamp);
  expect(git("show", "--name-only", "--format=%s", "HEAD").trim().split("\n").filter(Boolean))
    .toEqual(["The project's own", "apps/web/app.ts", "apps/web/new.ts"]);
  expect((await hostGitIndex(root)).files).toEqual([]);
  expect(git("status", "--porcelain")).toBe(" M other.ts\nA  staged.ts\n");
});

it("commits only the changes that somebody looked at", async () => {
  const { root, git } = projectInRepository();
  writeFileSync(join(root, "app.ts"), "one\n2\n");
  const seen = (await hostGitIndex(root)).stamp;
  expect((await hostGitIndex(root)).stamp).toBe(seen);
  writeFileSync(join(root, "late.ts"), "late\n");
  for (const stamp of [seen, undefined]) {
    await expect(hostGitAction(root, "commitAll", undefined, "Two files", stamp)).rejects.toThrow("changed since you looked");
  }
  expect(git("log", "--format=%s").trim()).toBe("initial");
  // Nothing was prepared for a commit that didn't happen.
  expect(git("diff", "--cached", "--name-only")).toBe("");
  await hostGitAction(root, "commitAll", undefined, "Two files", (await hostGitIndex(root)).stamp);
  await expect(hostGitAction(root, "commitAll", undefined, "Again", (await hostGitIndex(root)).stamp))
    .rejects.toThrow("There is nothing to commit");
});

it("notices other words, another branch and another commit of a repository inside", async () => {
  const { root, git } = projectInRepository();
  const edited = join(root, "app.ts");
  const fresh = join(root, "new.ts");
  writeFileSync(edited, "one\n2\n");
  writeFileSync(fresh, "new\n");
  const inner = join(root, "inner");
  mkdirSync(inner);
  const inside = (...args: string[]) => execFileSync("git", ["-c", "user.name=T", "-c", "user.email=t@example.test", ...args], { cwd: inner });
  inside("init", "-q");
  inside("commit", "-q", "--allow-empty", "-m", "first");
  const changes: [string, () => void][] = [
    ["a changed file, as long as before", () => writeFileSync(edited, "one\n3\n")],
    ["a new file, as long as before", () => writeFileSync(fresh, "NEW\n")],
    ["a branch", () => git("switch", "-qc", "other")],
    ["a repository inside", () => inside("commit", "-q", "--allow-empty", "-m", "second")],
  ];
  for (const [what, change] of changes) {
    const seen = await hostGitIndex(root);
    change();
    const now = await hostGitIndex(root);
    expect(now.files, what).toEqual(seen.files);
    await expect(hostGitAction(root, "commitAll", undefined, "x", seen.stamp), what).rejects.toThrow("changed since you looked");
  }
  expect(git("log", "--format=%s").trim()).toBe("initial");
});

it("counts the lines of files with any name", async () => {
  const { root, git } = projectInRepository();
  writeFileSync(join(root, "grüße 你好.ts"), "one\ntwo\nthree\nfour\nfive\n");
  writeFileSync(join(root, "old name.ts"), "1\n2\n3\n4\n5\n6\n7\n8\n");
  git("add", "-A");
  git("commit", "-qm", "names");
  writeFileSync(join(root, "grüße 你好.ts"), "one\n2\n3\nfour\nfive\n");
  git("mv", "apps/web/old name.ts", "apps/web/new name.ts");
  writeFileSync(join(root, "new name.ts"), "1\n2\n3\n4\n5\n6\n7\neight\nnine\n");
  git("add", "-A");
  const { files } = await hostGitIndex(root);
  expect(files.map(({ relative, additions, deletions }) => [relative.normalize("NFC"), additions, deletions]).sort()).toEqual([
    ["grüße 你好.ts", 2, 2], ["new name.ts", 2, 1],
  ]);
});

it("says why a commit or a push failed, without the message it was given", async () => {
  const { top, root, git } = projectInRepository();
  const message = "A title\n\nand a longer story";
  const failure = async (action: string, stamp?: string) =>
    hostGitAction(root, action, undefined, message, stamp).then(() => "", (error: Error) => error.message);
  // git answers this one like a result.
  expect(await failure("commit")).toContain("nothing to commit");
  expect(await failure("commit")).not.toContain("longer story");
  const hook = join(top, ".git", "hooks", "pre-commit");
  mkdirSync(join(top, ".git", "hooks"), { recursive: true });
  writeFileSync(hook, "#!/bin/sh\necho 'the tests failed'\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(root, "app.ts"), "one\n");
  if (process.platform !== "win32") {
    expect(await failure("commitAll", (await hostGitIndex(root)).stamp)).toBe("the tests failed");
  }
  git("remote", "add", "origin", join(top, "nowhere"));
  expect(await failure("push")).toContain("does not appear to be a git repository");
  expect(await failure("push")).not.toContain("Command failed");
});

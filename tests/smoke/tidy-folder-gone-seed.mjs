// Two finished chats whose worktree folders were deleted outside the app, as
// the nightly cleanup does: one branch has landed, one still has a commit.
import { execFileSync } from "node:child_process";
import { writeFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";
import { assertSmokeDataPath } from "../../scripts/smoke-lib.mjs";

const [, , appData, project] = process.argv;
assertSmokeDataPath(appData);
if (!basename(project).startsWith("monocode-smoke-")) {
  throw new Error("Tidy needs a disposable smoke project");
}
const git = (cwd, ...args) => execFileSync("git", ["-C", cwd, ...args], { stdio: "inherit" });

const db = new DatabaseSync(join(appData, "monocode.db"), { timeout: 5000 });
try {
  const insert = db.prepare(`
    INSERT INTO sessions
      (id, cwd, harness, model, runtime_mode, title, blocks_json, has_user_message,
       created_at, updated_at, branch, worktree_cwd, worktree_meta_json)
    VALUES (?, ?, 'codex', 'codex:gpt-5.4', 'default', ?, ?, 1, ?, ?, ?, ?, ?)
  `);
  for (const id of ["gone-landed", "gone-ahead"]) {
    const folder = join(`${project}-worktrees`, id);
    git(project, "worktree", "add", "-b", `mc/${id}`, folder, "main");
    if (id === "gone-ahead") {
      writeFileSync(join(folder, "b.txt"), "two\n");
      git(folder, "add", "b.txt");
      git(folder, "-c", "user.name=Smoke", "-c", "user.email=smoke@example.com", "commit", "-m", "only here");
    }
    git(project, "worktree", "remove", folder);
    const at = Date.now() - 86_400_000;
    insert.run(id, project, id, JSON.stringify([
      { id: "prompt", role: "user", text: id },
      { id: "reply", role: "assistant", text: "Safe to close: nothing left to do." },
    ]), at, at, `mc/${id}`, folder, JSON.stringify({ mergeTarget: "main" }));
  }
} finally {
  db.close();
}

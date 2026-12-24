// Finished chats whose worktree folders were deleted outside the app, as the
// nightly cleanup does:
// - gone-landed: its branch has landed
// - gone-ahead: its branch still has a commit
// - gone-moved: the work is on a branch the chat never saved, folder just deleted
// - gone-branchless: the branch was deleted too
import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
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
  for (const id of ["gone-landed", "gone-ahead", "gone-moved", "gone-branchless"]) {
    const folder = join(`${project}-worktrees`, id);
    git(project, "worktree", "add", "-b", `mc/${id}`, folder, "main");
    if (id === "gone-moved") git(folder, "switch", "-c", "fix/moved");
    if (id === "gone-ahead" || id === "gone-moved") {
      writeFileSync(join(folder, "b.txt"), "two\n");
      git(folder, "add", "b.txt");
      git(folder, "-c", "user.name=Smoke", "-c", "user.email=smoke@example.com", "commit", "-m", "only here");
    }
    if (id === "gone-moved") rmSync(folder, { recursive: true });
    else git(project, "worktree", "remove", folder);
    if (id === "gone-branchless") git(project, "branch", "-D", `mc/${id}`);
    const at = Date.now() - 86_400_000;
    insert.run(id, project, id, JSON.stringify([
      { id: "prompt", role: "user", text: id },
      { id: "reply", role: "assistant", text: "Safe to close: nothing left to do." },
    ]), at, at, `mc/${id}`, folder, JSON.stringify({ mergeTarget: "main" }));
  }
} finally {
  db.close();
}

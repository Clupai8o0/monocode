// The smoke driver can seed preferences but can't set a chat's last-save date.
import { DatabaseSync } from "node:sqlite";
import { basename, join } from "node:path";
import { assertSmokeDataPath } from "../../scripts/smoke-lib.mjs";

const [, , appData, project] = process.argv;
assertSmokeDataPath(appData);
if (!basename(project).startsWith("monocode-smoke-")) {
  throw new Error("Tidy needs a disposable smoke project");
}

const db = new DatabaseSync(join(appData, "monocode.db"), { timeout: 5000 });
try {
  const insert = db.prepare(`
    INSERT INTO sessions
      (id, cwd, harness, model, runtime_mode, title, blocks_json, has_user_message,
       created_at, updated_at, branch, worktree_cwd, worktree_meta_json,
       provider_session_id, context_used, context_window)
    VALUES (?, ?, 'codex', 'codex:gpt-5.4', 'default', ?, ?, 1, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const id of ["stale-a", "stale-b", "stale-c", "clean"]) {
    const clean = id === "clean";
    const at = Date.now() - (clean ? 1 : 8) * 86_400_000;
    const text = clean ? "Safe to close: nothing left to do." : `Not safe to close: waiting for ${id}.`;
    insert.run(id, project, id, JSON.stringify([
      { id: "prompt", role: "user", text: id },
      { id: "reply", role: "assistant", text },
    ]), at, at, clean ? "mc/tidy-clean" : "main",
    clean ? project + "-worktrees/clean" : null,
    clean ? JSON.stringify({ mergeTarget: "main" }) : null,
    // The freed chat keeps its agent conversation to resume after a restore.
    clean ? "smoke-conversation" : null, clean ? 1234 : null, clean ? 200000 : null);
  }
} finally {
  db.close();
}

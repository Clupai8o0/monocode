// After Tidy frees a chat's folder, its agent conversation must be kept beside the chat, not on it.
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { assertSmokeDataPath } from "../../scripts/smoke-lib.mjs";

const [, , appData] = process.argv;
assertSmokeDataPath(appData);
const db = new DatabaseSync(join(appData, "monocode.db"), { timeout: 5000, readOnly: true });
try {
  const chat = db.prepare(
    "SELECT worktree_removed, provider_session_id, context_used FROM sessions WHERE id = 'clean'").get();
  const kept = db.prepare(
    "SELECT harness, provider_session_id, context_used, context_window FROM worktree_resumes WHERE session_id = 'clean'").get();
  const got = JSON.stringify({ chat, kept });
  if (chat?.worktree_removed !== 1 || chat.provider_session_id != null || chat.context_used != null) {
    throw new Error(`the freed chat should be detached with no conversation: ${got}`);
  }
  if (kept?.harness !== "codex" || kept.provider_session_id !== "smoke-conversation"
    || kept.context_used !== 1234 || kept.context_window !== 200000) {
    throw new Error(`the conversation was not kept for the restore: ${got}`);
  }
  console.log(`kept ${kept.provider_session_id} for the restore`);
} finally {
  db.close();
}

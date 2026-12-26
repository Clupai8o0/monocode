#!/usr/bin/env node
// Writes synthetic usage dated "now" for the port-cost smoke.
// Usage: node tests/smoke/cost-fixtures.mjs <home> <appData> [append]
// Expected (API prices): today main $30 (Opus $20 + Sonnet $10), cx $40 (Fable 5.2),
// so $70.00 today and $90.00 for the week (cx Opus $20 three days ago).
// Projects: "shop" gets Opus $20 (main) and Fable $40 (cx, from a deleted worktree),
// "blog" gets Sonnet $10, and the rest has no folder.
// `append` adds one Haiku 5.5 call ($0.50) to main's transcript: $70.50 today.
import {
  appendFileSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const [home, appData, mode] = process.argv.slice(2);
if (!home || !appData) {
  console.error("usage: cost-fixtures.mjs <home> <appData> [append]");
  process.exit(2);
}
// The first run wipes <home>, so only accept a folder made for these fixtures.
if (!/[\\/]\.cost-home[\\/]?$/.test(home)) {
  console.error(
    `refusing to use ${home}: the fixture home must be a .cost-home folder`,
  );
  process.exit(2);
}

const now = Date.now() - 5_000;
const iso = (ms) => new Date(ms).toISOString();
const threeDaysAgo = (() => {
  const day = new Date(now);
  day.setDate(day.getDate() - 3);
  day.setHours(12, 0, 0, 0);
  return day.getTime();
})();

const shop = join(home, "work/shop");
const claude = (id, model, at, output, cwd = shop) =>
  JSON.stringify({
    type: "assistant",
    cwd,
    timestamp: iso(at),
    message: { id, model, usage: { input_tokens: 0, output_tokens: output } },
  });

function write(path, lines) {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${lines.join("\n")}\n`);
}

const main = join(home, ".claude/projects/p/a.jsonl");
if (mode === "append") {
  appendFileSync(main, `${claude("m5", "claude-haiku-5-5", now, 1_000_000)}\n`);
  console.log("appended");
  process.exit(0);
}

rmSync(home, { recursive: true, force: true });
mkdirSync(join(shop, ".git"), { recursive: true });
write(main, [
  // One response logged twice: only the fuller copy counts.
  claude("m1", "claude-opus-5-5", now, 10),
  claude("m1", "claude-opus-5-5", now, 1_000_000),
]);
write(join(home, ".claude/projects/p/subagents/b.jsonl"), [
  // A copy of m1 in another file (resumed chat): still counted once.
  claude("m1", "claude-opus-5-5", now, 1_000_000),
]);
write(join(home, ".claude/projects/blog/d.jsonl"), [
  claude("m2", "claude-sonnet-5-5", now, 1_000_000, join(home, "work/blog")),
]);
write(join(home, ".claude-exec/projects/q/c.jsonl"), [
  claude("m3", "claude-fable-5-2", now, 1_000_000, `${shop}-worktrees/mc-1`),
  claude("m4", "claude-opus-5-5", threeDaysAgo, 1_000_000),
]);
const tokens = (total, input, cached, output) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: 0,
  total_tokens: total,
});
write(join(home, ".codex/sessions/2026/12/22/rollout-smoke.jsonl"), [
  JSON.stringify({
    timestamp: iso(now),
    type: "turn_context",
    payload: { model: "gpt-6.3-astra" },
  }),
  JSON.stringify({
    timestamp: iso(now),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: tokens(1500, 1000, 400, 500) },
    },
  }),
  JSON.stringify({
    timestamp: iso(now + 1),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: { total_token_usage: tokens(3000, 2000, 800, 1000) },
    },
  }),
]);
const grok = JSON.stringify({
  turns: [
    {
      endedAt: iso(now),
      totalTokens: 3500,
      modelUsage: {
        "grok-smoke": {
          inputTokens: 3000,
          cachedReadTokens: 1000,
          outputTokens: 500,
          reasoningTokens: 200,
          totalTokens: 3500,
          modelCalls: 1,
        },
      },
    },
  ],
});
for (const session of ["original", "fork"]) {
  write(join(home, ".grok/sessions/p", session, "usage.json"), [grok]);
}

function varint(value) {
  const bytes = [];
  while (value >= 128) {
    bytes.push((value % 128) | 128);
    value = Math.floor(value / 128);
  }
  return Buffer.from([...bytes, value]);
}

function field(number, value) {
  if (typeof value === "number") {
    return Buffer.concat([varint(number * 8), varint(value)]);
  }
  const bytes = Buffer.from(value);
  return Buffer.concat([varint(number * 8 + 2), varint(bytes.length), bytes]);
}

function database(path) {
  mkdirSync(dirname(path), { recursive: true });
  return new DatabaseSync(path);
}

const conversation = database(
  join(home, ".gemini/antigravity-cli/conversations/smoke.db"),
);
conversation.exec(`
  PRAGMA journal_mode=WAL;
  CREATE TABLE steps(idx INTEGER PRIMARY KEY, metadata BLOB);
  CREATE TABLE gen_metadata(idx INTEGER PRIMARY KEY, data BLOB);
`);
conversation
  .prepare("INSERT INTO steps VALUES (1, ?)")
  .run(field(1, field(1, Math.floor(now / 1000))));
const usage = Buffer.concat([
  field(2, 2000),
  field(3, 400 + 300), // Output includes thinking.
  field(5, 4000),
  field(11, "smoke-response"),
]);
const generation = Buffer.concat([field(4, usage), field(19, "gemini-smoke")]);
conversation
  .prepare("INSERT INTO gen_metadata VALUES (1, ?)")
  .run(Buffer.concat([field(1, generation), field(2, varint(1))]));
conversation.close();

const opencode = database(join(home, ".local/share/opencode/opencode.db"));
opencode.exec("CREATE TABLE message(id TEXT, time_created INTEGER, data TEXT)");
opencode.prepare("INSERT INTO message VALUES (?, ?, ?)").run(
  "smoke",
  now,
  JSON.stringify({
    role: "assistant",
    modelID: "glm-smoke",
    cost: 0,
    tokens: { input: 100, output: 40, reasoning: 60 },
  }),
);
opencode.close();

// A second Claude login that is a link to cx: must not count twice.
const accounts = join(appData, "provider-accounts/claude");
mkdirSync(accounts, { recursive: true });
rmSync(join(accounts, "account-smoke-cx"), { force: true });
symlinkSync(join(home, ".claude-exec"), join(accounts, "account-smoke-cx"));
console.log("written");

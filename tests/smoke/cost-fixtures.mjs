#!/usr/bin/env node
// Writes fake Claude and Codex transcripts dated "now" for the port-cost smoke.
// Usage: node tests/smoke/cost-fixtures.mjs <home> <appData> [append]
// Expected (API prices): today main $30 (Opus $20 + Sonnet $10), cx $40 (Fable 5.2),
// so $70.00 today and $90.00 for the week (cx Opus $20 three days ago).
// `append` adds one Haiku 5.5 call ($0.50) to main's transcript: $70.50 today.
import {
  appendFileSync,
  mkdirSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";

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

const claude = (id, model, at, output) =>
  JSON.stringify({
    type: "assistant",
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
write(main, [
  // One response logged twice: only the fuller copy counts.
  claude("m1", "claude-opus-5-5", now, 10),
  claude("m1", "claude-opus-5-5", now, 1_000_000),
]);
write(join(home, ".claude/projects/p/subagents/b.jsonl"), [
  // A copy of m1 in another file (resumed chat): still counted once.
  claude("m1", "claude-opus-5-5", now, 1_000_000),
  claude("m2", "claude-sonnet-5-5", now, 1_000_000),
]);
write(join(home, ".claude-exec/projects/q/c.jsonl"), [
  claude("m3", "claude-fable-5-2", now, 1_000_000),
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
// A second Claude login that is a link to cx: must not count twice.
const accounts = join(appData, "provider-accounts/claude");
mkdirSync(accounts, { recursive: true });
rmSync(join(accounts, "account-smoke-cx"), { force: true });
symlinkSync(join(home, ".claude-exec"), join(accounts, "account-smoke-cx"));
console.log("written");

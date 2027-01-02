#!/usr/bin/env node
// Answers `gh` from the FAKE_GH script. Never prints the environment.
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const args = process.argv.slice(2);

function logArgs() {
  const path = process.env.FAKE_AGENT_LOG;
  if (!path) return;
  const safe = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--token" || arg === "-H" || arg === "--header") {
      i += 1;
      continue;
    }
    if (arg.startsWith("--token=") || arg.startsWith("--header=") || (arg.startsWith("-H") && arg.length > 2)) {
      continue;
    }
    safe.push(arg);
  }
  try {
    appendFileSync(path, `${JSON.stringify(safe)}\n`);
  } catch {
    // The log path is an environment value, so a failure stays silent.
  }
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(1);
}

function ok(text) {
  process.stdout.write(text.endsWith("\n") ? text : `${text}\n`);
  process.exit(0);
}

function script() {
  const raw = process.env.FAKE_GH;
  if (typeof raw !== "string" || raw.trim() === "") fail("fake gh: no script");
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) fail("fake gh: bad script");
    return parsed;
  } catch {
    fail("fake gh: bad script");
  }
}

function flag(name) {
  const inline = args.find((arg) => arg.startsWith(`${name}=`));
  if (inline) return inline.slice(name.length + 1);
  const index = args.indexOf(name);
  if (index >= 0 && index + 1 < args.length) return args[index + 1];
  return undefined;
}

const VALUED = new Set([
  "--repo", "--json", "--head", "--title", "--body", "--body-file", "--base",
  "--token", "-H", "--header",
]);

function positionals(start) {
  const out = [];
  for (let i = start; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--") {
      out.push(...args.slice(i + 1));
      break;
    }
    if (arg.startsWith("-")) {
      if (VALUED.has(arg)) i += 1;
      continue;
    }
    out.push(arg);
  }
  return out;
}

function callsFile() {
  const dir = process.env.MONOCODE_SMOKE_OUT || tmpdir();
  mkdirSync(dir, { recursive: true });
  return join(dir, "fake-gh-calls.json");
}

function readState(file) {
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
    // A missing counter file is the first call.
  }
  return {};
}

// Epoch milliseconds. FAKE_GH_NOW overrides the clock in tests and is never printed.
function nowMs() {
  const raw = process.env.FAKE_GH_NOW;
  if (typeof raw === "string" && raw.trim() !== "") {
    const value = Number(raw);
    if (Number.isFinite(value)) return value;
  }
  return Date.now();
}

function timed(views) {
  return views.some(
    (view) => view && typeof view === "object" && Object.prototype.hasOwnProperty.call(view, "at"),
  );
}

function viewAt(view) {
  const at = view && typeof view === "object" ? view.at : undefined;
  return typeof at === "number" && Number.isFinite(at) ? at : 0;
}

function takeTimed(state, file, key, views) {
  const now = nowMs();
  const stored = state[key];
  const remembered =
    stored && typeof stored === "object" && Number.isFinite(Number(stored.t));
  const started = remembered ? Number(stored.t) : now;
  if (!remembered) {
    state[key] = { t: started };
    writeFileSync(file, `${JSON.stringify(state)}\n`);
  }
  const elapsed = (now - started) / 1000;
  let chosen = views[0];
  for (const view of views) {
    if (viewAt(view) <= elapsed) chosen = view;
  }
  return chosen;
}

function takeView(key, views) {
  const file = callsFile();
  const state = readState(file);
  if (timed(views)) return takeTimed(state, file, key, views);
  const used = Number.isInteger(state[key]) && state[key] > 0 ? state[key] : 0;
  const index = Math.min(used, views.length - 1);
  state[key] = Math.min(used + 1, views.length);
  writeFileSync(file, `${JSON.stringify(state)}\n`);
  return views[index];
}

function pick(view, fields) {
  const picked = {};
  if (!view || typeof view !== "object") return picked;
  for (const field of fields.split(",").map((field) => field.trim()).filter(Boolean)) {
    if (field === "at") continue;
    if (Object.prototype.hasOwnProperty.call(view, field)) picked[field] = view[field];
  }
  return picked;
}

logArgs();

if (args.includes("--version")) ok("gh version 2.99.0 (fake)");

if (args[0] === "auth" && args[1] === "status") {
  ok("github.com\n  ✓ Logged in to github.com account fake");
}

const spec = script();

if (args[0] === "pr" && args[1] === "view") {
  const number = positionals(2)[0];
  const fields = flag("--json");
  if (!number || fields === undefined) fail("fake gh: not supported: pr view");
  const repo = flag("--repo") || (typeof spec.create?.repo === "string" ? spec.create.repo : "");
  if (!repo) fail("fake gh: not found");
  const key = `${repo}#${String(number).replace(/^#/, "")}`;
  const views = spec.prs?.[key]?.views;
  if (!Array.isArray(views) || views.length === 0) fail(`fake gh: not found: ${key}`);
  ok(JSON.stringify(pick(takeView(key, views), fields)));
}

if (args[0] === "pr" && args[1] === "create") {
  const create = spec.create;
  if (!create || typeof create.repo !== "string" || create.repo === "" || !Number.isInteger(create.number)) {
    fail("fake gh: no create");
  }
  ok(`https://github.com/${create.repo}/pull/${create.number}`);
}

if (args[0] === "pr" && args[1] === "list") {
  if (!flag("--head")) fail("fake gh: not supported: pr list");
  ok("[]");
}

fail(`fake gh: not supported: ${args.slice(0, 2).join(" ")}`);

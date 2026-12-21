#!/usr/bin/env node
// Smoke helper for Ring only at saved places: checks location.json in the
// smoke's places folder has the old app's exact shape and answer, and that the
// shared alerts hook (alerts.py ring_here) reads it the same way.
//
//   node tests/smoke/ring-places-check.mjs <dir> [--ring true|false] [--reason R]
//        [--place NAME|null] [--save-at] [--advanced] [--has-place NAME]
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const [dir, ...rest] = process.argv.slice(2);
const opts = {};
for (let i = 0; i < rest.length; i += 1) {
  const key = rest[i].replace(/^--/, "");
  const next = rest[i + 1];
  if (next === undefined || next.startsWith("--")) {
    opts[key] = true;
  } else {
    opts[key] = next;
    i += 1;
  }
}

function fail(message) {
  console.error(`ring-places-check: ${message}`);
  process.exit(1);
}

const file = join(dir, "location.json");
const text = readFileSync(file, "utf8");
const data = JSON.parse(text);
const keys = Object.keys(data).join(",");
if (keys !== "at,place,reason,ring") {
  fail(`keys are ${keys}, wanted at,place,reason,ring (${text})`);
}
if (!Number.isInteger(data.at) || typeof data.ring !== "boolean" || typeof data.reason !== "string") {
  fail(`bad types: ${text}`);
}
if (data.place !== null && typeof data.place !== "string") {
  fail(`bad place: ${text}`);
}
const age = Date.now() / 1000 - data.at;
if (age < -2 || age > 75) {
  fail(`at is ${Math.round(age)} s old, wanted a write within the last minute (${text})`);
}
if (opts.ring !== undefined && String(data.ring) !== opts.ring) {
  fail(`ring is ${data.ring}, wanted ${opts.ring} (${text})`);
}
if (opts.reason !== undefined && data.reason !== opts.reason) {
  fail(`reason is ${data.reason}, wanted ${opts.reason} (${text})`);
}
if (opts.place !== undefined && String(data.place) !== opts.place) {
  fail(`place is ${data.place}, wanted ${opts.place} (${text})`);
}

if (opts["has-place"] !== undefined) {
  const saved = JSON.parse(readFileSync(join(dir, "places.json"), "utf8"));
  const names = (saved.places ?? []).map((place) => place.name);
  if (!names.includes(opts["has-place"])) {
    fail(`places.json has ${names.join(", ")}, wanted ${opts["has-place"]}`);
  }
}

const atFile = join(dir, "smoke-at.txt");
if (opts["save-at"]) {
  writeFileSync(atFile, String(data.at));
}
if (opts.advanced) {
  const before = Number(readFileSync(atFile, "utf8"));
  if (!(data.at > before)) {
    fail(`at did not move on: ${before} then ${data.at}`);
  }
}

// The shared hook must give the same answer from this file.
const hooks = join(homedir(), "Documents/Obsidian/brain/30-resources/_meta/claude-shared/hooks");
if (existsSync(join(hooks, "alerts.py"))) {
  const python = existsSync("/opt/homebrew/bin/python3") ? "/opt/homebrew/bin/python3" : "python3";
  const code = [
    "import sys",
    "sys.path.insert(0, sys.argv[1])",
    "import alerts",
    "alerts.LOCATION = sys.argv[2]",
    "print(alerts.ring_here({'follow_places': True, 'places_fresh': 600}))",
  ].join("\n");
  const said = execFileSync(python, ["-I", "-c", code, hooks, file], { encoding: "utf8" }).trim();
  if (said !== (data.ring ? "True" : "False")) {
    fail(`alerts.py ring_here says ${said}, file says ring=${data.ring}`);
  }
  console.log(`ok ring=${data.ring} reason=${data.reason} place=${data.place} alerts.py=${said}`);
} else {
  console.log(`ok ring=${data.ring} reason=${data.reason} place=${data.place} (alerts.py not found)`);
}

#!/usr/bin/env node
import { readFileSync, writeFileSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const repo = "Clupai8o0/monocode-bugs";
const home = homedir();
const privateText = (value) => String(value).split(home).join("~");

function options(argv) {
  let log =
    process.platform === "darwin"
      ? join(
          home,
          "Library",
          "Application Support",
          "com.monocode.next",
          "logs",
        )
      : join(
          process.env.XDG_DATA_HOME || join(home, ".local", "share"),
          "com.monocode.next",
          "logs",
        );
  let dryRun = false;
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--dry-run") {
      dryRun = true;
    } else if (
      argv[i] === "--log" &&
      argv[i + 1] &&
      !argv[i + 1].startsWith("--")
    ) {
      log = argv[++i];
    } else {
      throw new Error(
        "Usage: node scripts/file-errors.mjs [--log DIR] [--dry-run]",
      );
    }
  }
  return { log, dryRun };
}

function readOptional(path) {
  try {
    return readFileSync(path, "utf8");
  } catch (error) {
    if (error.code === "ENOENT") {
      return undefined;
    }
    throw error;
  }
}

function groupLogs(log) {
  const groups = new Map();
  let bad = 0;
  for (const name of ["errors.1.jsonl", "errors.jsonl"]) {
    for (const line of (readOptional(join(log, name)) ?? "").split("\n")) {
      if (!line.trim()) {
        continue;
      }
      let entry;
      try {
        entry = JSON.parse(line);
        if (
          !entry ||
          ["fingerprint", "where", "message", "appVersion", "time"].some(
            (key) => typeof entry[key] !== "string",
          ) ||
          !entry.fingerprint ||
          !Number.isFinite(Date.parse(entry.time)) ||
          (entry.stack !== undefined && typeof entry.stack !== "string")
        ) {
          throw new Error("Invalid entry");
        }
      } catch {
        bad += 1;
        continue;
      }
      let group = groups.get(entry.fingerprint);
      if (!group) {
        group = {
          count: 0,
          first: entry.time,
          last: entry.time,
          latest: entry,
          versions: new Set(),
          stackTime: -Infinity,
          stack: "",
          times: new Map(),
        };
        groups.set(entry.fingerprint, group);
      }
      group.count += 1;
      const timestamp = Date.parse(entry.time);
      group.times.set(timestamp, (group.times.get(timestamp) ?? 0) + 1);
      group.versions.add(entry.appVersion);
      if (Date.parse(entry.time) < Date.parse(group.first)) {
        group.first = entry.time;
      }
      if (Date.parse(entry.time) >= Date.parse(group.last)) {
        group.last = entry.time;
        group.latest = entry;
      }
      if (entry.stack && Date.parse(entry.time) >= group.stackTime) {
        group.stack = entry.stack;
        group.stackTime = Date.parse(entry.time);
      }
    }
  }
  if (bad) {
    console.warn(`Warning: skipped ${bad} bad log lines`);
  }
  return groups;
}

function readFiled(path) {
  const content = readOptional(path);
  if (content === undefined) {
    return Object.create(null);
  }
  try {
    const data = JSON.parse(content);
    if (
      !data ||
      Array.isArray(data) ||
      typeof data !== "object" ||
      Object.values(data).some(
        (value) =>
          !value ||
          typeof value.url !== "string" ||
          !/^https:\/\/github\.com\/Clupai8o0\/monocode-bugs\/issues\/\d+$/.test(
            value.url,
          ) ||
          !Number.isSafeInteger(value.count) ||
          value.count < 0 ||
          typeof value.lastSeen !== "string" ||
          !Number.isFinite(Date.parse(value.lastSeen)) ||
          (value.lastSeenCount !== undefined &&
            (!Number.isSafeInteger(value.lastSeenCount) ||
              value.lastSeenCount < 1)),
      )
    ) {
      throw new Error("Invalid issue records");
    }
    return Object.assign(Object.create(null), data);
  } catch (error) {
    throw new Error(`Cannot read ${path}: ${error.message}`);
  }
}

function gh(args) {
  const result = spawnSync("gh", args, { encoding: "utf8", shell: false });
  if (result.error || result.status !== 0) {
    throw new Error(
      `gh ${args.slice(0, 2).join(" ")} failed: ${result.error?.message || result.stderr?.trim() || `exit ${result.status}`}`,
    );
  }
  return result.stdout.trim();
}

function body(fingerprint, group) {
  const metadata = privateText(
    [
      "Automatically captured by MonoCode.",
      `Fingerprint: ${fingerprint}`,
      `Where: ${group.latest.where}`,
      `Count: ${group.count}`,
      `First seen: ${group.first}`,
      `Last seen: ${group.last}`,
      `App versions: ${[...group.versions].sort().join(", ")}`,
    ].join("\n"),
  ).slice(0, 800);
  // Reserve space for the stack even when a capped message fills 4 KB.
  return [
    metadata,
    "",
    "Message:",
    privateText(group.latest.message).slice(0, 650),
    "",
    "Latest stack:",
    privateText(group.stack || "(no stack available)").slice(0, 1200),
    "",
    "Extra:",
    privateText(JSON.stringify(group.latest.extra ?? {})).slice(0, 200),
  ]
    .join("\n")
    .slice(0, 3000);
}

function main() {
  const { log, dryRun } = options(process.argv.slice(2));
  const groups = groupLogs(log);
  const path = join(log, "filed.json");
  const filed = readFiled(path);
  for (const [fingerprint, group] of groups) {
    const existing = filed[fingerprint];
    let added = group.count;
    if (existing) {
      const cursor = Date.parse(existing.lastSeen);
      added = [...group.times].reduce(
        (sum, [time, count]) => sum + (time > cursor ? count : 0),
        0,
      );
      const ties = group.times.get(cursor) ?? 0;
      added +=
        existing.lastSeenCount === undefined
          ? added === 0
            ? Math.max(0, group.count - existing.count)
            : 0
          : Math.max(0, ties - existing.lastSeenCount);
    }
    if (existing && added === 0) {
      continue;
    }
    const count = (existing?.count ?? 0) + added;
    const message = privateText(group.latest.message)
      .replace(/\s+/g, " ")
      .slice(0, 80);
    const title = `[auto] ${privateText(group.latest.where).replace(/\s+/g, " ")}: ${message}`;
    const text = existing
      ? privateText(`Count: ${count}\nLast seen: ${group.last}`)
      : body(fingerprint, group);
    if (dryRun) {
      console.log(
        `${existing ? `Would comment on ${existing.url}` : `Would file ${title}`}\n${text}\n`,
      );
      continue;
    }
    const url =
      existing?.url ??
      gh([
        "issue",
        "create",
        "-R",
        repo,
        "--label",
        "bug",
        "--label",
        "auto-filed",
        "--title",
        title,
        "--body",
        text,
      ]);
    if (
      !/^https:\/\/github\.com\/Clupai8o0\/monocode-bugs\/issues\/\d+$/.test(
        url,
      )
    ) {
      throw new Error(`gh returned an invalid issue URL: ${url}`);
    }
    if (existing) {
      gh(["issue", "comment", url, "-R", repo, "--body", text]);
    }
    filed[fingerprint] = {
      url,
      count,
      lastSeen: group.last,
      lastSeenCount: group.times.get(Date.parse(group.last)),
    };
    // Save after each successful operation, preserving progress if gh fails later.
    const temp = `${path}.${process.pid}.tmp`;
    writeFileSync(temp, JSON.stringify(filed, null, 2) + "\n", { mode: 0o600 });
    renameSync(temp, path);
    console.log(`${existing ? "Updated" : "Filed"} ${url}`);
  }
}

try {
  main();
} catch (error) {
  console.error(`file-errors: ${privateText(error.message)}`);
  process.exitCode = 1;
}

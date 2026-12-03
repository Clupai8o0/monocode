import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
  rmSync,
  existsSync,
} from "node:fs";
import { tmpdir, homedir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

let dir: string;
let log: string;
let record: string;
let env: NodeJS.ProcessEnv;
const script = resolve("scripts/file-errors.mjs");
function entry(fingerprint = "a", time = "2026-12-01T00:00:00Z", extra = {}) {
  return {
    fingerprint,
    time,
    where: "harness:spawn",
    kind: "reported",
    message: `Missing ${homedir()}/code/file.ts`,
    stack: `at spawn (${homedir()}/src/child.ts:10:1)`,
    appVersion: "0.16.0",
    ...extra,
  };
}
function writeLog(entries: unknown[], name = "errors.jsonl") {
  writeFileSync(
    join(log, name),
    entries.map((value) => JSON.stringify(value)).join("\n") + "\n",
  );
}
function run(...args: string[]) {
  return spawnSync(process.execPath, [script, "--log", log, ...args], {
    env,
    encoding: "utf8",
  });
}
function calls(): string[][] {
  return existsSync(record)
    ? readFileSync(record, "utf8")
        .trim()
        .split("\n")
        .map((line) => JSON.parse(line))
    : [];
}

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "monocode-file-errors-"));
  log = join(dir, "logs");
  mkdirSync(log);
  const bin = join(dir, "bin");
  mkdirSync(bin);
  record = join(dir, "calls.jsonl");
  writeFileSync(
    join(bin, "gh"),
    `#!/usr/bin/env node
import { appendFileSync } from 'node:fs';
appendFileSync(process.env.GH_RECORD, JSON.stringify(process.argv.slice(2)) + '\\n');
if (process.env.GH_FAIL) { console.error('gh unavailable'); process.exit(1); }
console.log('https://github.com/Clupai8o0/monocode-bugs/issues/123');
`,
    { mode: 0o755 },
  );
  writeFileSync(join(dir, "package.json"), '{"type":"module"}');
  env = {
    ...process.env,
    PATH: `${bin}:${process.env.PATH}`,
    GH_RECORD: record,
  };
});

afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("file-errors CLI", () => {
  it("groups both logs, files once and remembers the issue", () => {
    writeLog([
      entry("a", "2026-12-02T00:00:00Z", {
        appVersion: "0.17.0",
        stack: "latest stack",
      }),
    ]);
    writeLog([entry()], "errors.1.jsonl");
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(calls()).toHaveLength(1);
    const args = calls()[0];
    expect(args.slice(0, 2)).toEqual(["issue", "create"]);
    expect(args).toContain("Clupai8o0/monocode-bugs");
    expect(args).toContain("auto-filed");
    const body = args[args.indexOf("--body") + 1];
    for (const part of [
      "Count: 2",
      "2026-12-01",
      "2026-12-02",
      "0.16.0",
      "0.17.0",
      "latest stack",
    ]) {
      expect(body).toContain(part);
    }
    expect(body).not.toContain(homedir());
    expect(
      JSON.parse(readFileSync(join(log, "filed.json"), "utf8")).a,
    ).toMatchObject({
      count: 2,
      url: "https://github.com/Clupai8o0/monocode-bugs/issues/123",
    });
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(1);
  });

  it("comments once on growth, then leaves unchanged counts alone", () => {
    writeLog([entry()]);
    expect(run().status).toBe(0);
    writeLog([
      entry(),
      entry("a", "2026-12-02T00:00:00Z"),
      entry("a", "2026-12-03T00:00:00Z"),
    ]);
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1].slice(0, 3)).toEqual([
      "issue",
      "comment",
      "https://github.com/Clupai8o0/monocode-bugs/issues/123",
    ]);
    expect(calls()[1].at(-1)).toContain("Count: 3");
    expect(calls()[1].at(-1)).toContain("2026-12-03");
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it("counts new occurrences after rotation removes the earlier log entries", () => {
    writeLog([entry(), entry("a", "2026-12-02T00:00:00Z")]);
    expect(run().status).toBe(0);
    writeLog([entry("a", "2026-12-03T00:00:00Z")]);
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1].at(-1)).toContain("Count: 3");
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it("counts additional occurrences with the same timestamp only once", () => {
    writeLog([entry(), entry()]);
    expect(run().status).toBe(0);
    writeLog([entry(), entry(), entry()]);
    expect(run().status).toBe(0);
    expect(calls()[1].at(-1)).toContain("Count: 3");
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
  });

  it("counts an older entry that reaches the log after a newer one", () => {
    writeLog([entry("a", "2026-12-03T00:00:00Z")]);
    expect(run().status).toBe(0);
    writeLog([
      entry("a", "2026-12-03T00:00:00Z"),
      entry("a", "2026-12-02T00:00:00Z"),
    ]);
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(2);
    expect(calls()[1].at(-1)).toContain("Count: 2");
  });

  it("refuses to run while another live run holds the lock", () => {
    writeLog([entry()]);
    writeFileSync(join(log, "filed.lock"), String(process.pid));
    const blocked = run();
    expect(blocked.status).not.toBe(0);
    expect(blocked.stderr).toContain("another file-errors run");
    expect(calls()).toHaveLength(0);
    // A lock left by a dead process is taken over.
    writeFileSync(join(log, "filed.lock"), "999999");
    expect(run().status).toBe(0);
    expect(calls()).toHaveLength(1);
    expect(existsSync(join(log, "filed.lock"))).toBe(false);
    // A lock another run has created but not yet stamped is still held.
    writeFileSync(join(log, "filed.lock"), "");
    expect(run().stderr).toContain("another file-errors run");
  });

  it("masks home everywhere, caps bodies and passes shell syntax literally", () => {
    const message =
      `${homedir()}/repo $(touch SHOULD_NOT_EXIST); \`whoami\` ` +
      "x".repeat(200);
    writeLog([
      entry("odd", undefined, {
        message,
        extra: { path: homedir() },
        stack: `${homedir()}/src/child.ts\n` + "s".repeat(5000),
      }),
    ]);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const args = calls()[0];
    expect(JSON.stringify(args)).not.toContain(homedir());
    expect(args[args.indexOf("--title") + 1]).toContain(
      "$(touch SHOULD_NOT_EXIST)",
    );
    expect(args[args.indexOf("--body") + 1].length).toBeLessThanOrEqual(3000);
    expect(args[args.indexOf("--body") + 1]).toContain("~/src/child.ts");
  });

  it("keeps the diagnostic stack when the message reaches the log size cap", () => {
    writeLog([
      entry("large", undefined, {
        message: "m".repeat(4096),
        stack: "at usefulFunction (/src/child.ts:1:2)",
      }),
    ]);
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    const args = calls()[0];
    const body = args[args.indexOf("--body") + 1];
    expect(body.length).toBeLessThanOrEqual(3000);
    expect(body).toContain("at usefulFunction");
  });

  it("dry run prints creates and comments without gh or state changes", () => {
    writeLog([entry()]);
    const first = run("--dry-run");
    expect(first.status, first.stderr).toBe(0);
    expect(first.stdout).toContain("[auto] harness:spawn");
    expect(first.stdout).not.toContain(homedir());
    expect(calls()).toHaveLength(0);
    expect(existsSync(join(log, "filed.json"))).toBe(false);
    expect(run().status).toBe(0);
    const filed = readFileSync(join(log, "filed.json"), "utf8");
    writeLog([entry(), entry()]);
    expect(run("--dry-run").stdout).toContain("Count: 2");
    expect(readFileSync(join(log, "filed.json"), "utf8")).toBe(filed);
    expect(calls()).toHaveLength(1);
  });

  it("skips malformed JSON and malformed entries with a warning", () => {
    writeFileSync(
      join(log, "errors.jsonl"),
      `${JSON.stringify(entry())}\nnot json\nnull\n{}\n`,
    );
    const result = run();
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).toContain("3 bad log lines");
    expect(calls()).toHaveLength(1);
  });

  it("fails clearly on gh errors without recording an unfiled issue", () => {
    writeLog([entry()]);
    env.GH_FAIL = "1";
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("gh unavailable");
    expect(existsSync(join(log, "filed.json"))).toBe(false);
  });

  it("rejects a corrupt filed registry instead of creating duplicates", () => {
    writeLog([entry()]);
    writeFileSync(join(log, "filed.json"), "invalid json");
    const result = run();
    expect(result.status).not.toBe(0);
    expect(result.stderr).toContain("filed.json");
    expect(calls()).toHaveLength(0);
  });
});

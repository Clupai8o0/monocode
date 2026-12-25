import { afterEach, expect, it } from "vitest";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  openSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { basename, join } from "node:path";
import { tmpdir } from "node:os";
import { version } from "../package.json";
import { DatabaseSync } from "node:sqlite";
import { DEFAULT_PORT, HOST_DIR_NAME } from "./identity";

const template = readFileSync(
  "src-tauri/src/remote_bootstrap.sh",
  "utf8",
).replaceAll("\r\n", "\n");
const nodeVersion = template.match(/^NODE_VERSION=([\d.]+)$/m)?.[1];
// The shell the installer runs under. Set it to try another one than this
// machine's sh, such as dash, which is sh on Debian and Ubuntu.
const shell = process.env.MONOCODE_TEST_SH ?? "sh";
const directories: string[] = [];
afterEach(() => {
  for (const dir of directories.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

it("pins the same Unix Node archives and wrapper as host/package.mjs", () => {
  const packaging = readFileSync("host/package.mjs", "utf8");
  expect(packaging).toContain(`const nodeVersion = "${nodeVersion}"`);
  const pins = Array.from(
    packaging.matchAll(/"((?:darwin|linux)-[\w]+)":\s*"([a-f0-9]{64})"/g),
    ([, target, hash]) => [target, hash],
  );
  expect(pins).toHaveLength(4);
  expect(
    Array.from(
      template.matchAll(/([\w-]+)\) NODE_SHA256=([a-f0-9]{64}) ;;/g),
      ([, target, hash]) => [target, hash],
    ).sort(),
  ).toEqual(pins.sort());
  const wrapper = packaging.match(/'(#!\/bin\/sh\\n[^']+)'/)![1];
  expect(template).toContain(wrapper.replaceAll("\\n", "\n"));
});

const sha256 = (data: Buffer) =>
  createHash("sha256").update(data).digest("hex");
const unix = it.skipIf(process.platform === "win32");

function fixture() {
  const dir = mkdtempSync(join(tmpdir(), "monocode-bootstrap-"));
  directories.push(dir);
  const home = join(dir, "host with spaces ' and $data");
  const base = join(home, HOST_DIR_NAME);
  const source = join(dir, "source");
  const tools = join(dir, "tools");
  const target = `${process.platform}-${process.arch}`;
  const stem = `node-v${nodeVersion}-${target}`;
  const archive = join(dir, "node.tar.gz");
  const events = join(dir, "events");
  mkdirSync(source);
  mkdirSync(tools);
  mkdirSync(home);
  mkdirSync(join(dir, stem, "bin"), { recursive: true });
  writeFileSync(
    join(dir, stem, "bin/node"),
    `#!/bin/sh
if [ "$1" = --version ]; then echo v${nodeVersion}; exit 0; fi
# The installer's own scripts (database restore) need the real runtime.
if [ "$1" = --no-warnings ]; then exec "$MONOCODE_TEST_REAL_NODE" "$@"; fi
exec sh "$@"
`,
    { mode: 0o755 },
  );
  execFileSync("tar", ["-czf", archive, "-C", dir, stem]);
  const nodeHash = sha256(readFileSync(archive));
  writeFileSync(
    join(tools, "curl"),
    `#!/bin/sh
set -eu
case "$*" in *"https://nodejs.org/dist/v${nodeVersion}/${stem}.tar.gz"*) ;; *) exit 1 ;; esac
while [ "$1" != -o ]; do shift; done
cp "$MONOCODE_TEST_ARCHIVE" "$2"
echo download >> "$MONOCODE_TEST_EVENTS"
`,
    { mode: 0o755 },
  );

  function payload(id: string) {
    writeFileSync(join(source, "provider-guard.mjs"), "guard " + id);
    writeFileSync(
      join(source, "host.mjs"),
      `#!/bin/sh
id=${id}
case "$1" in
  --help) if [ "$id" = legacy ]; then echo legacy; else echo 'default ~/${HOST_DIR_NAME}'; fi ;;
  --version) if [ "$id" = wrong ]; then echo wrong; else echo ${version}; fi ;;
  service)
    echo "$id $*" >> "$MONOCODE_TEST_EVENTS"
    # What the CLI exits with when the engine was not stopped: 75 busy, 76 cannot say.
    case "$*" in *--only-if-idle*)
      # A signal reaches the installer (this script's parent) while it is asking.
      if [ -f "$HOME/signal" ]; then kill -TERM "$PPID"; fi
      if [ -f "$HOME/idle-stop" ]; then exit "$(cat "$HOME/idle-stop")"; fi ;;
    esac
    # One start that fails, as when the engine it finds is on its way down.
    if [ "$2" = install ] && [ -f "$HOME/start-fails-once" ]; then
      rm "$HOME/start-fails-once"; exit 1
    fi
    # One slow start, to hold the installer's lock for a while.
    if [ "$2" = install ] && [ -f "$HOME/slow" ]; then
      slow=$(cat "$HOME/slow"); rm "$HOME/slow"; sleep "$slow"
    fi
    B="$HOME/${HOST_DIR_NAME}"
    N="$MONOCODE_TEST_REAL_NODE"
    if [ "$2" = install ] && [ -f "$B/host.db" ]; then
      "$N" -e "$MONOCODE_TEST_DESCRIBE_DB" "$B/host.db" >> "$HOME/started-on"
    fi
    if { [ "$id" = migrates ] || [ "$id" = drops ]; } && [ "$2" = install ]; then
      cp "$B/host.db" "$B/backups/host-v1-2026-12-17T00-00-00.000Z.db"
      # Migrates, pairs one device and revokes another, then dies without
      # closing, leaving its changes in the write-ahead log.
      "$N" -e "$MONOCODE_TEST_MIGRATE_DB" "$B/host.db" "$id"
    fi
    if [ "$id" = stuck ] && [ "$2" = install ]; then touch "$HOME/stuck"; fi
    if [ "$id" = broken ] && [ "$2" = install ]; then exit 1; fi ;;
  connection-info)
    if [ "$id" = hung ]; then exec sleep 60; fi
    if [ "$2" = --require-current ] && [ -f "$HOME/stuck" ]; then exit 1; fi
    case "$id" in unhealthy|migrates|drops) exit 1 ;; esac
    echo '{"port":3775,"pid":123}' ;;
  *) exit 1 ;;
esac
`,
    );
    return execFileSync("tar", [
      "-czf",
      "-",
      "-C",
      source,
      "host.mjs",
      "provider-guard.mjs",
    ]);
  }

  function render(data: Buffer, digest = sha256(data)) {
    // Only this test's rendered copy accepts a different pin or shorter deadline.
    const input = template
      .replaceAll("@@HOST_DIR_NAME@@", HOST_DIR_NAME)
      .replace("@@DEFAULT_PORT@@", String(DEFAULT_PORT))
      .replace("@@VERSION@@", `'${version}'`)
      .replace("@@PAYLOAD_SHA256@@", digest)
      .replace("@@PAYLOAD@@", data.toString("base64"))
      .replace(
        /NODE_SHA256=[a-f0-9]{64}/g,
        'NODE_SHA256="$MONOCODE_TEST_NODE_SHA256"',
      )
      .replace(
        "HEALTH_TIMEOUT=${MONOCODE_HOST_HEALTH_TIMEOUT:-30}",
        "HEALTH_TIMEOUT=2",
      );
    expect(input).toContain("HEALTH_TIMEOUT=2\n");
    return input;
  }

  function environment(upgrade: boolean, onlyIfIdle: boolean) {
    return {
      HOME: home,
      PATH: `${tools}:/usr/bin:/bin`,
      MONOCODE_TEST_ARCHIVE: archive,
      MONOCODE_TEST_EVENTS: events,
      MONOCODE_TEST_NODE_SHA256: nodeHash,
      MONOCODE_TEST_REAL_NODE: process.execPath,
      MONOCODE_TEST_DESCRIBE_DB: `console.log(${describeDb.toString()}(process.argv[1]))`,
      MONOCODE_TEST_MIGRATE_DB: `
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1]);
db.exec("PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0");
db.prepare("UPDATE data SET v = ?").run("v2");
db.prepare("DELETE FROM devices WHERE id = ?").run("gone");
db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("added", "Added", "h-added");
db.prepare("INSERT INTO devices VALUES (?, ?, ?)").run("handset", "Handset", "phone:handset");
db.exec("CREATE TABLE IF NOT EXISTS phones (device TEXT, key TEXT, rights TEXT, created_at INTEGER, last_seen INTEGER)");
db.prepare("INSERT INTO phones VALUES (?, ?, ?, ?, ?)").run("handset", "k", "[]", 1, null);
db.exec("CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT)");
db.prepare("INSERT OR REPLACE INTO metadata VALUES (?, ?)").run("phoneHidden", "[\\"/secret\\"]");
if (process.argv[2] === "drops") db.exec("DROP TABLE devices");
process.exit(0);
`,
      MONOCODE_HOST_FORCE_UPGRADE: upgrade ? "1" : "0",
      MONOCODE_HOST_ONLY_IF_IDLE: onlyIfIdle ? "1" : "0",
    };
  }

  /** `deaf`: whoever was reading what the script says has gone, as after a cancel. */
  function run(
    data: Buffer,
    upgrade = false,
    digest = sha256(data),
    onlyIfIdle = false,
    extra: { env?: Record<string, string>; deaf?: boolean } = {},
  ) {
    const args = extra.deaf ? ["-c", `${shell} -s 2>&1 >/dev/null | true`] : ["-s"];
    return spawnSync(shell, args, {
      input: render(data, digest),
      encoding: "utf8",
      timeout: 10_000,
      env: { ...environment(upgrade, onlyIfIdle), ...extra.env },
    });
  }

  /** A first install that is not waited for; resolves with its exit status. */
  function start(data: Buffer) {
    // Read from a file: the runs that follow block this process, which could
    // not go on feeding a pipe meanwhile.
    const script = join(dir, "script");
    writeFileSync(script, render(data));
    const input = openSync(script, "r");
    const child = spawn(shell, ["-s"], {
      env: environment(false, false),
      stdio: [input, "ignore", "ignore"],
    });
    closeSync(input);
    return new Promise<number | null>((resolve) => child.on("close", resolve));
  }
  const active = () => readFileSync(join(base, "runtime-path"), "utf8").trim();
  const log = () => readFileSync(events, "utf8").trim().split("\n");
  return { home, base, archive, active, payload, run, start, log };
}

unix(
  "installs from stdin, reuses verified files and upgrades only on request",
  () => {
    const { base, active, payload, run, log } = fixture();
    const first = payload("first");
    const second = payload("second");
    const result = run(first);
    expect(result.status, result.stderr).toBe(0);
    expect(JSON.parse(result.stdout)).toEqual({ port: 3775, pid: 123 });
    const original = active();
    expect(original).toBe(
      join(base, "runtime", `${version}-${sha256(first).slice(0, 12)}`),
    );
    expect(readdirSync(original).sort()).toEqual([
      "bin",
      "host.mjs",
      "monocode-host",
      "provider-guard.mjs",
      "version.json",
    ]);
    expect(
      JSON.parse(readFileSync(join(original, "version.json"), "utf8")),
    ).toEqual({
      version,
      nodeVersion,
      target: `${process.platform}-${process.arch}`,
    });
    const file = join(original, "host.mjs");
    const inode = statSync(file).ino;
    expect(run(first, true).status).toBe(0);
    expect(statSync(file).ino).toBe(inode);
    expect(run(second).status).toBe(0);
    expect(active()).toBe(original);
    expect(log().join("\n")).not.toContain("uninstall");
    expect(run(second, true).status).toBe(0);
    expect(active()).not.toBe(original);
    expect(log().filter((line) => line === "download")).toHaveLength(1);
    expect(log().slice(-2)).toEqual([
      "second service uninstall --reason update",
      "second service install --port 3775 --no-wait",
    ]);
    writeFileSync(join(active(), "provider-guard.mjs"), "damaged");
    expect(run(second, true).status).toBe(0);
    expect(readFileSync(join(active(), "provider-guard.mjs"), "utf8")).toBe(
      "guard second",
    );
  },
);

unix("an update nobody asked for waits while turns are running", () => {
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  const second = payload("second");
  const quiet = () => run(second, true, sha256(second), true);

  // The new build asks the engine to stop only if idle, in one step, as the
  // installed one may be too old to know how. The engine refused.
  const asked = "second service uninstall --reason update --only-if-idle";
  writeFileSync(join(home, "idle-stop"), "75");
  const before = log().length;
  const waiting = quiet();
  expect(waiting.status).toBe(75);
  expect(waiting.stderr).toContain("MONOCODE_HOST_BUSY");
  expect(waiting.stdout).toBe("");
  expect(active()).toBe(original);
  // Nothing else was done to the machine: no second stop, no start.
  expect(log().slice(before)).toEqual([asked]);

  // Once the turns are over, the same request goes through.
  rmSync(join(home, "idle-stop"));
  expect(quiet().status).toBe(0);
  expect(active()).not.toBe(original);
  expect(log().slice(-2)).toEqual([asked, "second service install --port 3775 --no-wait"]);
});

unix("an update nobody asked for leaves an engine that cannot say alone", () => {
  // An engine from before the question, or one too loaded to answer it.
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  writeFileSync(join(home, "idle-stop"), "76");
  const before = log().length;
  const second = payload("second");
  const result = run(second, true, sha256(second), true);
  expect(result.status).toBe(75);
  expect(result.stderr).toContain("MONOCODE_HOST_UNSURE");
  expect(result.stderr).not.toContain("MONOCODE_HOST_BUSY");
  expect(active()).toBe(original);
  expect(log().slice(before)).toEqual(["second service uninstall --reason update --only-if-idle"]);
});

unix("a person's own update does not ask the engine first", () => {
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  writeFileSync(join(home, "idle-stop"), "75");
  const second = payload("second");
  expect(run(second, true, sha256(second)).status).toBe(0);
  expect(active()).not.toBe(original);
  expect(log().slice(-2)).toEqual([
    "second service uninstall --reason update",
    "second service install --port 3775 --no-wait",
  ]);
});

unix.each([
  { name: "while it still answers", answers: true },
  { name: "once it no longer answers", answers: false },
  // The CLI that asks was killed, as when the machine runs out of memory.
  { name: "when the asking was killed", answers: true, code: "137" },
])("an engine whose idle stop failed is started, never stopped, $name", ({ answers, code }) => {
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  writeFileSync(join(home, "idle-stop"), code ?? "1");
  if (!answers) writeFileSync(join(home, "stuck"), "");
  const before = log().length;
  const second = payload("second");
  const result = run(second, true, sha256(second), true);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("could not be stopped for the update");
  expect(active()).toBe(original);
  // Nobody knows whether it stopped. Stopping it would cut off its turns;
  // starting it does nothing to one that is still running.
  expect(log().slice(before)).toEqual([
    "second service uninstall --reason update --only-if-idle",
    "first service install --port 3775",
  ]);
});

unix("an engine that was on its way down when asked is started on the second try", () => {
  // The stop reached it and the answer was lost. The first start finds it
  // still closing and gives up; by the second it has gone.
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  writeFileSync(join(home, "idle-stop"), "1");
  writeFileSync(join(home, "start-fails-once"), "");
  const before = log().length;
  const second = payload("second");
  const result = run(second, true, sha256(second), true);
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("could not be stopped for the update");
  expect(active()).toBe(original);
  expect(log().slice(before)).toEqual([
    "second service uninstall --reason update --only-if-idle",
    "first service install --port 3775",
    "first service install --port 3775",
  ]);
});

unix("a start that hangs is given up on, so the machine is not held for it", () => {
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  writeFileSync(join(home, "idle-stop"), "1");
  // The engine it finds takes the start and does not answer for far longer than the limit.
  writeFileSync(join(home, "slow"), "30");
  const before = log().length;
  const second = payload("second");
  const began = Date.now();
  const result = run(second, true, sha256(second), true);
  expect(result.status).toBe(1);
  expect(Date.now() - began).toBeLessThan(9_000);
  expect(result.stderr).toContain("could not be stopped for the update");
  expect(active()).toBe(original);
  expect(log().slice(before)).toEqual([
    "second service uninstall --reason update --only-if-idle",
    "first service install --port 3775",
    "first service install --port 3775",
  ]);
});

unix("an update the app began itself is dropped once the app has let go of it", () => {
  const { active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  const before = log().length;
  const second = payload("second");
  // Nobody reads what it says any more, as after a person's own setup called
  // it off: the engine is not even asked, and the machine is free at once.
  run(second, true, sha256(second), true, { deaf: true });
  expect(log().slice(before)).toEqual([]);
  expect(active()).toBe(original);
  // With the app still there the same update goes through.
  const attached = run(second, true, sha256(second), true);
  expect(attached.status, attached.stderr).toBe(0);
  expect(active()).not.toBe(original);
});

unix("a lock left behind long ago, by a machine that lost power, is taken over", () => {
  const dir = mkdtempSync(join(tmpdir(), "monocode-lock-"));
  directories.push(dir);
  const block = template.slice(template.indexOf("# lock:begin"), template.indexOf("# lock:end"));
  // A machine with neither flock nor shlock, where the lock is a folder that
  // nothing clears after a restart.
  const script = `set -eu\nBASE='${dir}'\nLOCK_WAIT=0\ncommand() { return 1; }\n${block}echo held\n`;
  const take = () => spawnSync(shell, ["-s"], { input: script, encoding: "utf8", timeout: 10_000 });
  const lock = join(dir, "install.lock.d");
  mkdirSync(lock);
  const recent = new Date(Date.now() - 10 * 60_000);
  utimesSync(lock, recent, recent);
  const refused = take();
  expect(refused.status).toBe(1);
  expect(refused.stderr).toContain("Another host installation is running");
  const old = new Date(Date.now() - 31 * 60_000);
  utimesSync(lock, old, old);
  // Another setup is taking it over at this moment. A second one would remove
  // the lock the first is about to make, so it stays out.
  const taking = join(dir, "install.lock.old");
  mkdirSync(taking);
  expect(take().status).toBe(1);
  expect(Date.now() - statSync(lock).mtimeMs).toBeGreaterThan(30 * 60_000);
  // That one was cut off in the middle and left its marker. Old enough, the
  // marker is cleared by the next to come, and the one after takes the lock.
  utimesSync(taking, old, old);
  expect(take().status).toBe(1);
  expect(existsSync(taking)).toBe(false);
  expect(Date.now() - statSync(lock).mtimeMs).toBeGreaterThan(30 * 60_000);
  const taken = take();
  expect(taken.status, taken.stderr).toBe(0);
  expect(taken.stdout).toBe("held\n");
  // The lock is its own now, made afresh, and the next waiter can take over in turn.
  expect(Date.now() - statSync(lock).mtimeMs).toBeLessThan(60_000);
  expect(existsSync(taking)).toBe(false);
});

unix("a signal while the engine is being asked does not restart a busy engine", () => {
  const { home, active, payload, run, log } = fixture();
  expect(run(payload("first")).status).toBe(0);
  const original = active();
  const second = payload("second");
  const asked = "second service uninstall --reason update --only-if-idle";
  writeFileSync(join(home, "signal"), "");

  // Busy: the answer stands, and nothing else is done to the machine.
  writeFileSync(join(home, "idle-stop"), "75");
  let before = log().length;
  expect(run(second, true, sha256(second), true).status).toBe(75);
  expect(log().slice(before)).toEqual([asked]);
  expect(active()).toBe(original);

  // Idle, so it was stopped: the signal is acted on and the engine is put back.
  rmSync(join(home, "idle-stop"));
  before = log().length;
  const stopped = run(second, true, sha256(second), true);
  expect(stopped.status).toBe(130);
  expect(stopped.stderr).toContain("the previous engine is running again");
  expect(log().slice(before)).toEqual([
    asked,
    "first service uninstall --reason update",
    "first service install --port 3775",
  ]);
  expect(active()).toBe(original);
});

unix("puts the previous engine back when nobody is left to read why", () => {
  // The desktop let go (a cancelled setup, a dropped connection) and the script
  // ran on. Its first line into the closed connection must not end it there.
  const { active, payload, run, log } = fixture();
  expect(run(payload("good")).status).toBe(0);
  const original = active();
  run(payload("unhealthy"), true, undefined, false, { deaf: true });
  expect(active()).toBe(original);
  expect(log().slice(-3)).toEqual([
    "unhealthy service install --port 3775 --no-wait",
    "good service uninstall --reason update",
    "good service install --port 3775",
  ]);
});

unix("a person's setup waits for one still running; the app's own gives way", async () => {
  const { home, base, payload, run, start } = fixture();
  const first = payload("first");
  writeFileSync(join(home, "slow"), "4");
  const running = start(first);
  // The work folder appears right after the lock is taken.
  const held = () =>
    existsSync(base) && readdirSync(base).some((name) => name.startsWith(".install."));
  for (let tries = 0; !held() && tries < 100; tries++) spawnSync("sleep", ["0.05"]);
  expect(held()).toBe(true);
  const busy = "Another host installation is running";

  const second = payload("second");
  const quiet = run(second, true, sha256(second), true);
  expect(quiet.status).toBe(1);
  expect(quiet.stderr).toContain(busy);
  // A person's does not wait for good either.
  const impatient = run(first, false, undefined, false, {
    env: { MONOCODE_HOST_LOCK_WAIT: "1" },
  });
  expect(impatient.status).toBe(1);
  expect(impatient.stderr).toContain(busy);
  // With the usual patience it goes ahead once the other is done.
  const patient = run(first);
  expect(patient.status).toBe(0);
  expect(patient.stdout).toContain('"port":3775');
  expect(await running).toBe(0);
}, 30_000);

unix.each(["unhealthy", "wrong", "broken", "hung"])(
  "restores the pointer and restarts the previous service after upgrade failure (%s)",
  (id) => {
    const { base, active, payload, run, log } = fixture();
    expect(run(payload("good")).status).toBe(0);
    const original = active();
    const failed = run(payload(id), true);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(
      "Update failed; the previous engine is running again.",
    );
    expect(active()).toBe(original);
    expect(readdirSync(join(base, "runtime"))).toEqual([basename(original)]);
    expect(log().at(-1)).toBe("good service install --port 3775");
  },
);

/** "<data version> <device ids>"; runs inside the fake engine too. */
function describeDb(file: string): string {
  const { DatabaseSync } = require("node:sqlite");
  const db = new DatabaseSync(file);
  try {
    const v = db.prepare("SELECT v FROM data").get().v;
    const ids = db
      .prepare("SELECT id FROM devices ORDER BY id")
      .all()
      .map((row: { id: string }) => row.id);
    return `${v} ${ids.join(",")}`;
  } finally {
    db.close();
  }
}

function migratedFixture() {
  const setup = fixture();
  expect(setup.run(setup.payload("good")).status).toBe(0);
  const db = new DatabaseSync(join(setup.base, "host.db"));
  db.exec(`
    CREATE TABLE data (v TEXT);
    INSERT INTO data VALUES ('v1');
    CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
    INSERT INTO devices VALUES ('keep', 'Kept', 'h-keep'), ('gone', 'Revoked', 'h-gone');
  `);
  db.close();
  mkdirSync(join(setup.base, "backups"));
  const ancient = join(
    setup.base,
    "backups/host-v0-2026-01-01T00-00-00.000Z.db",
  );
  writeFileSync(ancient, "v0 data\n");
  return { ...setup, ancient, original: setup.active() };
}

unix(
  "puts the database copy back before restarting the previous engine",
  () => {
    const { home, base, ancient, original, active, payload, run, log } =
      migratedFixture();
    const failed = run(payload("migrates"), true);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain(
      "Restored the engine database from before the update (host-v1-2026-12-17T00-00-00.000Z.db).",
    );
    expect(failed.stderr).toContain(
      "Update failed; the previous engine is running again.",
    );
    expect(failed.stderr).not.toContain("could not be carried over");
    expect(active()).toBe(original);
    // The old data, with the pairing and the revocation made meanwhile.
    expect(describeDb(join(base, "host.db"))).toBe("v1 added,keep");
    expect(existsSync(join(base, ".host.db.restoring"))).toBe(false);
    expect(readFileSync(ancient, "utf8")).toBe("v0 data\n");
    const kept = readdirSync(join(base, "backups")).filter(
      (name) => name.endsWith(".db") && name.startsWith("failed-update-"),
    );
    expect(kept).toHaveLength(1);
    expect(describeDb(join(base, "backups", kept[0]))).toBe("v2 added,handset,keep");
    // The previous engine started again on the restored database.
    expect(log().at(-1)).toBe("good service install --port 3775");
    expect(
      readFileSync(join(home, "started-on"), "utf8").trim().split("\n").at(-1),
    ).toBe("v1 added,keep");
  },
);

unix("carries phones and hidden folders over when the previous engine knows them too", () => {
  const { base, payload, run } = migratedFixture();
  const file = join(base, "host.db");
  const before = new DatabaseSync(file);
  before.exec(`
    CREATE TABLE phones (device TEXT REFERENCES devices(id) ON DELETE CASCADE, key TEXT, rights TEXT, created_at INTEGER, last_seen INTEGER);
    INSERT INTO phones VALUES ('gone', 'old', '[]', 1, NULL);
    CREATE TABLE phone_codes (secret TEXT PRIMARY KEY, rights TEXT, expires_at INTEGER, device TEXT);
    INSERT INTO phone_codes VALUES ('code', '[]', 9e15, NULL);
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO metadata VALUES ('phoneHidden', '[]'), ('other', 'kept');
  `);
  before.close();
  const failed = run(payload("migrates"), true);
  expect(failed.stderr).not.toContain("could not be carried over");
  expect(describeDb(file)).toBe("v1 added,handset,keep");
  const after = new DatabaseSync(file);
  expect(after.prepare("SELECT device FROM phones").all()).toEqual([{ device: "handset" }]);
  expect(after.prepare("SELECT secret FROM phone_codes").all()).toEqual([]);
  expect(after.prepare("SELECT key, value FROM metadata ORDER BY key").all())
    .toEqual([{ key: "other", value: "kept" }, { key: "phoneHidden", value: '["/secret"]' }]);
  after.close();
});

unix(
  "leaves the database alone and does not restart while an engine still owns the folder",
  () => {
    const { base, original, active, payload, run, log } = migratedFixture();
    // Stands in for a failed engine that survived its service being removed.
    const ready = join(base, "..", "holder-ready");
    const holder = spawnSync(
      "sh",
      [
        "-c",
        `"${process.execPath}" --no-warnings -e '
const { writeFileSync } = require("node:fs");
const { DatabaseSync } = require("node:sqlite");
const db = new DatabaseSync(process.argv[1], { timeout: 20000 });
db.exec("BEGIN EXCLUSIVE");
writeFileSync(process.argv[2], "locked");
setTimeout(() => {}, 300000);
' "$1" "$2" >/dev/null 2>&1 & echo $!`,
        "sh",
        join(base, "owner.db"),
        ready,
      ],
      { encoding: "utf8" },
    );
    const pid = Number(holder.stdout.trim().split("\n")[0]);
    try {
      // Wait for the holder to say it has the lock; probing for it could race.
      for (let i = 0; i < 200 && !existsSync(ready); i++) {
        spawnSync("sleep", ["0.1"]);
      }
      expect(existsSync(ready)).toBe(true);
      const failed = run(payload("migrates"), true);
      expect(failed.status).toBe(1);
      expect(failed.stderr, failed.stderr).toContain(
        "An engine still owns the data folder.",
      );
      expect(failed.stderr).toContain("the previous engine was not started");
      expect(describeDb(join(base, "host.db"))).toBe("v2 added,handset,keep");
      expect(active()).toBe(original);
      expect(log().at(-1)).toBe("good service uninstall --reason update");
    } finally {
      try {
        process.kill(pid);
      } catch {
        // Already gone.
      }
    }
  },
);

unix(
  "does not restore while an engine from before the folder lock is alive",
  () => {
    const { base, original, active, payload, run, log } = migratedFixture();
    // Older engines only wrote their process id; this test process is alive.
    writeFileSync(join(base, "owner.lock"), String(process.pid));
    const failed = run(payload("migrates"), true);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("An engine still owns the data folder.");
    expect(failed.stderr).toContain("the previous engine was not started");
    expect(describeDb(join(base, "host.db"))).toBe("v2 added,handset,keep");
    expect(active()).toBe(original);
    expect(log().at(-1)).toBe("good service uninstall --reason update");
  },
);

unix(
  "does not put the copy back when device changes cannot be carried over",
  () => {
    const { base, original, active, payload, run, log } = migratedFixture();
    const failed = run(payload("drops"), true);
    expect(failed.status).toBe(1);
    expect(failed.stderr).toContain("could not be carried over");
    expect(failed.stderr).toContain("the previous engine was not started");
    const db = new DatabaseSync(join(base, "host.db"));
    expect(db.prepare("SELECT v FROM data").get()).toEqual({ v: "v2" });
    db.close();
    expect(existsSync(join(base, ".host.db.restoring"))).toBe(false);
    expect(active()).toBe(original);
    expect(log().at(-1)).toBe("good service uninstall --reason update");
  },
);

unix(
  "rejects a stale desktop build before switching or stopping a service",
  () => {
    const { active, payload, run, log } = fixture();
    expect(run(payload("good")).status).toBe(0);
    const previous = active();
    const events = log();
    const result = run(payload("legacy"), true);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain("not a MonoCode Next host");
    expect(active()).toBe(previous);
    expect(log()).toEqual(events);
  },
);

unix(
  "does not claim a successful rollback if a different process still owns the port",
  () => {
    const { active, payload, run } = fixture();
    expect(run(payload("good")).status).toBe(0);
    const previous = active();
    const result = run(payload("stuck"), true);
    expect(result.status).toBe(1);
    expect(result.stderr).toContain(
      "previous runtime was restored but did not start",
    );
    expect(active()).toBe(previous);
  },
);

unix("allows a new desktop build to retry a failed first install", () => {
  const { base, active, payload, run } = fixture();
  expect(run(payload("broken")).status).toBe(1);
  expect(existsSync(join(base, "runtime-path"))).toBe(false);
  const fixed = payload("fixed");
  expect(run(fixed).status).toBe(0);
  expect(active()).toContain(sha256(fixed).slice(0, 12));
});

unix("leaves an unmanaged running Next host and its launcher alone", () => {
  const { base, payload, run, log } = fixture();
  mkdirSync(join(base, "bin"), { recursive: true });
  const launcher = join(base, "bin/monocode-host");
  writeFileSync(launcher, "manual launcher");
  writeFileSync(join(base, "running.json"), "{}");
  const result = run(payload("good"));
  expect(result.status).toBe(1);
  expect(result.stderr).toContain("already running");
  expect(readFileSync(launcher, "utf8")).toBe("manual launcher");
  expect(log()).toEqual(["download"]);
});

unix("keeps three runtimes including an older previous target", () => {
  const { base, active, payload, run } = fixture();
  for (const id of ["first", "second", "third", "fourth"]) {
    expect(run(payload(id), true).status).toBe(0);
  }
  const root = join(base, "runtime");
  expect(readdirSync(root)).toHaveLength(3);
  const previous = active();
  utimesSync(previous, 1, 1);
  expect(run(payload("fifth"), true).status).toBe(0);
  expect(readdirSync(root)).toHaveLength(3);
  expect(readdirSync(root)).toEqual(
    expect.arrayContaining([basename(previous), basename(active())]),
  );
});

unix("rejects either checksum mismatch before publishing a runtime", () => {
  const { base, archive, payload, run } = fixture();
  const data = payload("good");
  expect(run(data, false, "0".repeat(64)).stderr).toContain(
    "checksum mismatch",
  );
  writeFileSync(archive, "damaged");
  expect(run(data).stderr).toContain("checksum mismatch");
  expect(existsSync(join(base, "runtime-path"))).toBe(false);
  expect(existsSync(join(base, "bin/monocode-host"))).toBe(false);
});

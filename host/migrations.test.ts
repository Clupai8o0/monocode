import { DatabaseSync } from "node:sqlite";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, openHostDatabase } from "./migrations";
import { HostStore } from "./store";

let path: string;
let backups: string;

beforeEach(() => {
  const directory = mkdtempSync(join(tmpdir(), "monocode-migrations-"));
  path = join(directory, "host.db");
  backups = join(directory, "backups");
  return () => rmSync(directory, { recursive: true, force: true });
});

function version(db: DatabaseSync) {
  return db.prepare("PRAGMA user_version").get()!.user_version;
}

function columns(db: DatabaseSync, table: string) {
  return db.prepare(`PRAGMA table_info(${table})`).all().map((row) => row.name);
}

it("creates the complete schema without backing up a fresh database", () => {
  const store = new HostStore(path);
  try {
    const { db } = store;
    expect(version(db)).toBe(LATEST_SCHEMA_VERSION);
    expect(columns(db, "metadata")).toEqual(["key", "value"]);
    expect(columns(db, "sync_docs")).toEqual(["name", "body", "rev", "updated_at", "device"]);
    expect(columns(db, "secret_refs")).toEqual(["name", "ref"]);
    expect(columns(db, "projects")).toEqual(["id", "cwd", "name", "origin", "created_at"]);
    expect(columns(db, "sessions")).toEqual(["id", "project_id", "snapshot", "summary", "provider_account"]);
    expect(columns(db, "receipts")).toEqual(["id", "signature", "receipt"]);
    expect(columns(db, "events")).toEqual(["session_id", "revision", "payload"]);
    expect(columns(db, "devices")).toEqual(["id", "name", "hash"]);
    expect(columns(db, "phones")).toEqual(["device", "key", "rights", "created_at", "last_seen", "machines"]);
    expect(columns(db, "phone_codes")).toEqual(["secret", "rights", "expires_at", "device"]);
    expect(existsSync(backups)).toBe(false);
  } finally {
    store.close();
  }
});

it("adds machine-local secret references to a version 1 database", () => {
  const first = new HostStore(path);
  const project = first.addProject("/demo", "Demo");
  first.db.exec("DROP TABLE IF EXISTS secret_refs; PRAGMA user_version=1");
  first.close();

  const upgraded = new HostStore(path);
  try {
    expect(version(upgraded.db)).toBe(LATEST_SCHEMA_VERSION);
    expect(columns(upgraded.db, "secret_refs")).toEqual(["name", "ref"]);
    expect(upgraded.projects()).toEqual([project]);
    expect(upgraded.environmentId).toBe(first.environmentId);
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^host-v1-/)]);
    upgraded.setSecretRef("DEPLOY_KEY", "op://Agents/deploy/key");
  } finally {
    upgraded.close();
  }
  const reopened = new HostStore(path);
  try {
    expect(reopened.listSecretRefs()).toEqual([{ name: "DEPLOY_KEY", ref: "op://Agents/deploy/key" }]);
  } finally {
    reopened.close();
  }
});

it("skips backups when only SQLite's internal tables remain", () => {
  const empty = new DatabaseSync(path);
  empty.exec("CREATE TABLE discarded (id INTEGER PRIMARY KEY AUTOINCREMENT); DROP TABLE discarded");
  empty.close();
  new HostStore(path).close();
  expect(existsSync(backups)).toBe(false);
});

it("backs up legacy rows before adding missing project and session columns", () => {
  const legacy = new DatabaseSync(path);
  legacy.exec(`
    CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE sync_docs (name TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL, updated_at INTEGER NOT NULL, device TEXT);
    CREATE TABLE projects (id TEXT PRIMARY KEY, cwd TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
    CREATE TABLE sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), snapshot TEXT NOT NULL);
    CREATE TABLE receipts (id TEXT PRIMARY KEY, signature TEXT NOT NULL, receipt TEXT NOT NULL);
    CREATE TABLE events (session_id TEXT NOT NULL REFERENCES sessions(id), revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(session_id, revision));
    CREATE TABLE devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);
    INSERT INTO metadata VALUES ('environmentId', 'legacy');
    INSERT INTO projects VALUES ('p', '/demo', 'Demo');
    INSERT INTO sessions VALUES ('s', 'p', '{}');
  `);
  legacy.close();

  const store = new HostStore(path);
  try {
    expect(store.environmentId).toBe("legacy");
    expect(store.db.prepare("SELECT * FROM projects").get()).toEqual({
      id: "p", cwd: "/demo", name: "Demo", origin: null, created_at: null,
    });
    expect(store.db.prepare("SELECT * FROM sessions").get()).toEqual({
      id: "s", project_id: "p", snapshot: "{}", summary: null, provider_account: null,
    });
    expect(version(store.db)).toBe(LATEST_SCHEMA_VERSION);
  } finally {
    store.close();
  }

  const files = readdirSync(backups);
  expect(files).toHaveLength(1);
  expect(files[0]).toMatch(/^host-v0-.*Z\.db$/);
  const file = join(backups, files[0]);
  if (process.platform !== "win32") {
    expect(statSync(backups).mode & 0o777).toBe(0o700);
    expect(statSync(file).mode & 0o777).toBe(0o600);
  }
  const copy = new DatabaseSync(file, { readOnly: true });
  try {
    expect(version(copy)).toBe(0);
    expect(copy.prepare("SELECT * FROM projects").get()).toEqual({ id: "p", cwd: "/demo", name: "Demo" });
    expect(copy.prepare("SELECT * FROM sessions").get()).toEqual({ id: "s", project_id: "p", snapshot: "{}" });
  } finally {
    copy.close();
  }
});

it("adopts an unversioned complete schema only once and leaves later opens unchanged", () => {
  const first = new HostStore(path);
  const project = first.addProject("/demo", "Demo", "cli");
  first.db.exec("PRAGMA user_version=0");
  first.close();
  new HostStore(path).close();
  const files = readdirSync(backups);
  expect(files).toHaveLength(1);
  const before = readFileSync(path);
  const reopened = new HostStore(path);
  try {
    expect(reopened.environmentId).toBe(first.environmentId);
    expect(reopened.projects()).toEqual([project]);
  } finally {
    reopened.close();
  }
  expect(readFileSync(path)).toEqual(before);
  expect(readdirSync(backups)).toEqual(files);
});

it("keeps the three newest snapshots across five upgrades and leaves unrelated files alone", () => {
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE records (value INTEGER); INSERT INTO records VALUES (0)");
  legacy.close();
  mkdirSync(backups);
  writeFileSync(join(backups, "host-v0-manual.db"), "manual");
  const steps = [];
  for (let i = 0; i < 5; i++) {
    steps.push((db: DatabaseSync) => db.exec("UPDATE records SET value=value+1"));
    openHostDatabase(path, steps).close();
  }
  const files = readdirSync(backups).sort();
  expect(files).toEqual([
    "host-v0-manual.db",
    expect.stringMatching(/^host-v2-/),
    expect.stringMatching(/^host-v3-/),
    expect.stringMatching(/^host-v4-/),
  ]);
  for (const [i, name] of files.slice(1).entries()) {
    const copy = new DatabaseSync(join(backups, name), { readOnly: true });
    try {
      expect(version(copy)).toBe(i + 2);
      expect(copy.prepare("SELECT value FROM records").get()!.value).toBe(i + 2);
    } finally {
      copy.close();
    }
  }
});

it("retains the current backup even if the clock moved backwards", () => {
  mkdirSync(backups);
  for (const year of [2097, 2098, 2099]) {
    writeFileSync(join(backups, `host-v0-${year}-01-01T00-00-00.000Z.db`), "");
  }
  const legacy = new DatabaseSync(path);
  legacy.exec("PRAGMA journal_mode=WAL; CREATE TABLE records (id TEXT); INSERT INTO records VALUES ('recent')");
  try {
    new HostStore(path).close();
    const files = readdirSync(backups).sort();
    expect(files).toHaveLength(3);
    const copy = new DatabaseSync(join(backups, files[0]), { readOnly: true });
    try {
      expect(copy.prepare("SELECT id FROM records").get()!.id).toBe("recent");
    } finally {
      copy.close();
    }
  } finally {
    legacy.close();
  }
});

it("refuses a newer database without even switching its journal mode", () => {
  const newer = LATEST_SCHEMA_VERSION + 1;
  const future = new DatabaseSync(path);
  future.exec(`CREATE TABLE newer (id TEXT); PRAGMA user_version=${newer}`);
  future.close();
  const before = readFileSync(path);
  expect(() => new HostStore(path).close()).toThrow(new Error(
    `This database was written by a newer MonoCode engine (schema ${newer}, this engine knows up to ${LATEST_SCHEMA_VERSION}). Update this engine instead of downgrading.`,
  ));
  expect(readFileSync(path)).toEqual(before);
  expect(existsSync(backups)).toBe(false);
});

it("rolls back only the failing step and backs up once for the whole upgrade", () => {
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE records (value TEXT); INSERT INTO records VALUES ('original')");
  legacy.close();
  expect(() => openHostDatabase(path, [
    (db) => db.exec("INSERT INTO records VALUES ('committed')"),
    (db) => {
      db.exec("ALTER TABLE records ADD COLUMN extra TEXT; DELETE FROM records");
      throw new Error("step failed");
    },
  ])).toThrow("step failed");
  const db = new DatabaseSync(path);
  try {
    expect(version(db)).toBe(1);
    expect(columns(db, "records")).toEqual(["value"]);
    expect(db.prepare("SELECT * FROM records ORDER BY rowid").all()).toEqual([
      { value: "original" }, { value: "committed" },
    ]);
    expect(readdirSync(backups)).toEqual([expect.stringMatching(/^host-v0-/)]);
  } finally {
    db.close();
  }
});

it("leaves the schema alone if an existing table cannot be backed up", () => {
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE records (value TEXT)");
  legacy.close();
  writeFileSync(backups, "not a directory");
  expect(() => new HostStore(path).close()).toThrow();
  const db = new DatabaseSync(path);
  try {
    expect(version(db)).toBe(0);
    expect(columns(db, "metadata")).toEqual([]);
    expect(columns(db, "records")).toEqual(["value"]);
  } finally {
    db.close();
  }
});

it.skipIf(process.platform === "win32")("does not follow a backup directory symlink", () => {
  const legacy = new DatabaseSync(path);
  legacy.exec("CREATE TABLE records (value TEXT)");
  legacy.close();
  const target = `${backups}-target`;
  mkdirSync(target);
  symlinkSync(target, backups, "dir");
  expect(() => new HostStore(path).close()).toThrow(/backups/);
  expect(readdirSync(target)).toEqual([]);
});

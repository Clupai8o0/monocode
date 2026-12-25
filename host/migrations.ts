import { randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";

type Migration = (db: DatabaseSync) => void;

// Append one synchronous step per version (index + 1). Never edit a shipped step.
const migrations: readonly Migration[] = [
  function schemaV1(db) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sync_docs (name TEXT PRIMARY KEY, body TEXT NOT NULL, rev INTEGER NOT NULL, updated_at INTEGER NOT NULL, device TEXT);
      CREATE TABLE IF NOT EXISTS projects (id TEXT PRIMARY KEY, cwd TEXT NOT NULL UNIQUE, name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS sessions (id TEXT PRIMARY KEY, project_id TEXT NOT NULL REFERENCES projects(id), snapshot TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS receipts (id TEXT PRIMARY KEY, signature TEXT NOT NULL, receipt TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS events (session_id TEXT NOT NULL REFERENCES sessions(id), revision INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY(session_id, revision));
      CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, hash TEXT NOT NULL UNIQUE);`);
    const columns = db.prepare("PRAGMA table_info(sessions)").all();
    if (!columns.some((column) => column.name === "summary")) {
      db.exec("ALTER TABLE sessions ADD COLUMN summary TEXT");
    }
    if (!columns.some((column) => column.name === "provider_account")) {
      db.exec("ALTER TABLE sessions ADD COLUMN provider_account TEXT");
    }
    const projectColumns = db.prepare("PRAGMA table_info(projects)").all();
    if (!projectColumns.some((column) => column.name === "origin")) {
      db.exec("ALTER TABLE projects ADD COLUMN origin TEXT");
    }
    if (!projectColumns.some((column) => column.name === "created_at")) {
      db.exec("ALTER TABLE projects ADD COLUMN created_at INTEGER");
    }
  },
  function schemaV2(db) {
    db.exec("CREATE TABLE IF NOT EXISTS secret_refs (name TEXT PRIMARY KEY, ref TEXT NOT NULL)");
  },
  function schemaV3(db) {
    // A phone is a device that connects through the relay: known by its key
    // instead of a token, and limited to its rights.
    db.exec(`
      CREATE TABLE IF NOT EXISTS phones (
        device TEXT PRIMARY KEY REFERENCES devices(id) ON DELETE CASCADE,
        key TEXT NOT NULL UNIQUE, rights TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen INTEGER);
      CREATE TABLE IF NOT EXISTS phone_codes (
        secret TEXT PRIMARY KEY, rights TEXT NOT NULL, expires_at INTEGER NOT NULL,
        device TEXT REFERENCES devices(id) ON DELETE CASCADE);`);
  },
  (db) => {
    // The other machines a phone was connected to from here.
    const columns = db.prepare("PRAGMA table_info(phones)").all().map((row) => row.name);
    if (!columns.includes("machines")) db.exec("ALTER TABLE phones ADD COLUMN machines TEXT");
    // A used code outlives its phone: the machine that made it may ask late who used it.
    db.exec(`
      CREATE TABLE used_codes (secret TEXT PRIMARY KEY, rights TEXT NOT NULL, expires_at INTEGER NOT NULL, device TEXT);
      INSERT INTO used_codes SELECT secret, rights, expires_at, device FROM phone_codes;
      DROP TABLE phone_codes;
      ALTER TABLE used_codes RENAME TO phone_codes;`);
  },
];

export const LATEST_SCHEMA_VERSION = migrations.length;

function schemaVersion(db: DatabaseSync, latest: number): number {
  const version = Number(db.prepare("PRAGMA user_version").get()!.user_version);
  if (version > latest) {
    throw new Error(
      `This database was written by a newer MonoCode engine (schema ${version}, this engine knows up to ${latest}). Update this engine instead of downgrading.`,
    );
  }
  return version;
}

const backupName = /^host-v(\d+)-(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{3}Z)\.db$/;

function backup(db: DatabaseSync, from: number) {
  const path = db.location();
  const userTable = db
    .prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name NOT GLOB 'sqlite_*'")
    .get();
  if (!path || !userTable) {
    return;
  }

  const directory = join(dirname(path), "backups");
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  if (!lstatSync(directory).isDirectory()) {
    throw new Error(`Expected a directory at ${directory}, refusing to follow a symlink`);
  }
  chmodSync(directory, 0o700);
  const timestamp = new Date().toISOString().replaceAll(":", "-");
  const file = `host-v${from}-${timestamp}.db`;
  const temporary = join(directory, `.${randomUUID()}.tmp`);

  // VACUUM cannot run inside the migration transaction. Read through a second
  // connection while BEGIN IMMEDIATE keeps other writers out of the snapshot.
  const source = new DatabaseSync(path, { readOnly: true });
  try {
    writeFileSync(temporary, "", { flag: "wx", mode: 0o600 });
    source.prepare("VACUUM INTO ?").run(temporary);
    renameSync(temporary, join(directory, file));
  } finally {
    source.close();
    rmSync(temporary, { force: true });
  }

  // Always keep the snapshot we just made, even if the machine's clock went back.
  const previous = readdirSync(directory, { withFileTypes: true })
    .filter((entry) => entry.isFile() && entry.name !== file)
    .map((entry) => backupName.exec(entry.name))
    .filter((match) => match !== null)
    .sort((a, b) => b[2].localeCompare(a[2]) || Number(b[1]) - Number(a[1]));
  for (const [name] of previous.slice(2)) {
    rmSync(join(directory, name));
  }
}

export function openHostDatabase(path: string, steps = migrations): DatabaseSync {
  // Enabling WAL changes the file header, and closing a writable connection
  // can checkpoint an existing WAL. Refuse newer files before either can happen.
  if (path !== ":memory:" && existsSync(path)) {
    const existing = new DatabaseSync(path, { readOnly: true });
    try {
      existing.exec("PRAGMA busy_timeout=5000");
      schemaVersion(existing, steps.length);
    } finally {
      existing.close();
    }
  }

  const db = new DatabaseSync(path);
  try {
    db.exec("PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
    let first = true;
    for (let i = schemaVersion(db, steps.length); i < steps.length; i++) {
      db.exec("BEGIN IMMEDIATE");
      // Another host command may have upgraded while we waited for the lock.
      if (schemaVersion(db, steps.length) === i) {
        if (first) {
          backup(db, i);
          first = false;
        }
        steps[i](db);
        db.exec(`PRAGMA user_version=${i + 1}`);
      }
      db.exec("COMMIT");
    }
    return db;
  } catch (error) {
    if (db.isTransaction) {
      db.exec("ROLLBACK");
    }
    db.close();
    throw error;
  }
}

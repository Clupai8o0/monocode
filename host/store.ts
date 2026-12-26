import type { DatabaseSync } from "node:sqlite";
import { randomUUID, createHash, randomBytes } from "node:crypto";
import { dirname, join } from "node:path";
import type {
  CommandReceipt,
  HostPhoneClue,
  HostPhonePlace, HostPhoneRemoval,
  HostProject,
  HostSession,
  HostSessionSummary,
  RemoteProvider,
  SessionSync,
} from "../src/features/connections/model/protocol";
import type { LinkedWorkItem } from "../src/features/sessions/model/session";
import { sessionNeedsInput } from "../src/features/sessions/model/session";
import { chatLine, chatRequest } from "./chat-line";
import { openHostDatabase } from "./migrations";

const CACHED_SESSIONS = 32;
const PHONE_CODE_MS = 5 * 60_000;
const KEEP_CODES_MS = 90 * 24 * 60 * 60_000;

/** What a phone may do besides reading its projects and chats. */
/** `clients`: also see the client projects. On its own: full control doesn't include it. */
export const PHONE_RIGHTS = ["chat", "files", "edit", "full", "clients"] as const;
export type PhoneRight = (typeof PHONE_RIGHTS)[number];
/** `unsure` holds what a window still has to check on the other machine. */
export type PhonePlaces = { machines: HostPhonePlace[]; unsure: HostPhoneClue[] };

export function sameClue(a: HostPhoneClue, b: HostPhoneClue): boolean {
  if (a.room !== b.room) return false;
  return "code" in a ? "code" in b && a.code === b.code : "device" in b && a.device === b.device;
}

/** Without `rights` it is a full device: another copy of the desktop app. */
export type HostDevice = { id: string; name: string; rights?: readonly PhoneRight[] };

function deviceFromRow(row: Record<string, unknown>): HostDevice {
  const device = { id: String(row.id), name: String(row.name) };
  if (row.rights == null) return device;
  const rights: unknown = JSON.parse(String(row.rights));
  // Unreadable rights are no rights, never full access.
  return { ...device, rights: PHONE_RIGHTS.filter((right) => Array.isArray(rights) && rights.includes(right)) };
}

function projectFromRow(row: Record<string, unknown>): HostProject {
  return {
    id: String(row.id),
    cwd: String(row.cwd),
    name: String(row.name),
    ...(row.origin === "cli" ? { origin: "cli" as const } : {}),
    ...(row.created_at != null ? { createdAt: Number(row.created_at) } : {}),
  };
}

export class HostStore {
  readonly db: DatabaseSync;
  readonly environmentId: string;
  readonly attachmentDir: string;
  readonly directory: string;
  // This process is the only session writer, so recently used snapshots are
  // served from memory instead of re-parsing whole transcripts. Callers must
  // treat returned values as immutable.
  private cache = new Map<string, HostSession>();

  constructor(path: string) {
    this.directory = dirname(path);
    this.attachmentDir = join(dirname(path), "attachments");
    this.db = openHostDatabase(path);
    this.db
      .prepare("INSERT OR IGNORE INTO metadata VALUES ('environmentId', ?)")
      .run(randomUUID());
    this.environmentId = String(
      this.db
        .prepare("SELECT value FROM metadata WHERE key='environmentId'")
        .get()!.value,
    );
  }

  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.cache.clear();
      try {
        this.db.exec("ROLLBACK");
      } catch (rollbackError) {
        console.error("Could not roll back host transaction:", rollbackError);
      }
      throw error;
    }
  }

  listSecretRefs(): { name: string; ref: string }[] {
    return this.db.prepare("SELECT name, ref FROM secret_refs ORDER BY name").all()
      .map((row) => ({ name: String(row.name), ref: String(row.ref) }));
  }

  setSecretRef(name: string, ref: string): void {
    this.db.prepare("INSERT INTO secret_refs (name, ref) VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET ref=excluded.ref")
      .run(name, ref);
  }

  removeSecretRef(name: string): void {
    this.db.prepare("DELETE FROM secret_refs WHERE name=?").run(name);
  }

  syncGet(name: string): { body: string | null; rev: number } {
    const row = this.db.prepare("SELECT body, rev FROM sync_docs WHERE name=?").get(name);
    return row ? { body: String(row.body), rev: Number(row.rev) } : { body: null, rev: 0 };
  }

  syncPut(name: string, body: string, baseRev: number, deviceId: string) {
    return this.transaction(() => {
      const current = this.syncGet(name);
      if (baseRev !== current.rev) {
        return { ok: false, conflict: true, ...current };
      }
      const rev = current.rev + 1;
      this.db.prepare(`INSERT OR REPLACE INTO sync_docs (name, body, rev, updated_at, device)
        VALUES (?, ?, ?, ?, ?)`)
        .run(name, body, rev, Date.now(), deviceId);
      return { ok: true, rev };
    });
  }

  project(id: string): HostProject {
    const row = this.db.prepare("SELECT * FROM projects WHERE id=?").get(id);
    if (!row) throw new Error("Project is not registered on this machine");
    return projectFromRow(row);
  }

  /** Without the ones only this computer's window uses: see `windowProject`. */
  projects(): HostProject[] {
    return this.db
      .prepare("SELECT * FROM projects WHERE origin IS NOT 'window' ORDER BY name")
      .all()
      .map(projectFromRow);
  }

  /** The project of a folder this computer's window has chats in. Until
   * something happens in it here, only phones hear of it. */
  windowProject(cwd: string, name: string): HostProject {
    this.db.prepare("INSERT OR IGNORE INTO projects (id, cwd, name, origin, created_at) VALUES (?, ?, ?, 'window', ?)")
      .run(randomUUID(), cwd, name, Date.now());
    return projectFromRow(this.db.prepare("SELECT * FROM projects WHERE cwd=?").get(cwd)!);
  }

  windowProjects(): HostProject[] {
    return this.db.prepare("SELECT * FROM projects WHERE origin='window' ORDER BY name").all().map(projectFromRow);
  }

  isWindowProject(id: string): boolean {
    return !!this.db.prepare("SELECT 1 FROM projects WHERE id=? AND origin='window'").get(id);
  }

  /** Makes a window's project an ordinary one. True when it wasn't yet. */
  adoptProject(id: string, origin?: HostProject["origin"]): boolean {
    return this.db.prepare("UPDATE projects SET origin=? WHERE id=? AND origin='window'").run(origin ?? null, id).changes > 0;
  }

  addProject(cwd: string, name: string, origin?: HostProject["origin"]): HostProject {
    return this.addProjectWithStatus(cwd, name, origin).project;
  }

  addProjectWithStatus(
    cwd: string,
    name: string,
    origin?: HostProject["origin"],
    openedAt?: number,
  ): { project: HostProject; added: boolean } {
    const inserted = this.db
      .prepare("INSERT OR IGNORE INTO projects (id, cwd, name, origin, created_at) VALUES (?, ?, ?, ?, ?)")
      .run(randomUUID(), cwd, name, origin ?? null, openedAt ?? Date.now());
    const find = () => projectFromRow(this.db.prepare("SELECT * FROM projects WHERE cwd=?").get(cwd)!);
    if (!inserted.changes && openedAt !== undefined) {
      this.db.prepare("UPDATE projects SET created_at=? WHERE cwd=?").run(openedAt, cwd);
    }
    const added = inserted.changes > 0 || this.adoptProject(find().id, origin);
    return { project: find(), added };
  }

  private remember(value: HostSession): HostSession {
    this.cache.delete(value.session.id);
    this.cache.set(value.session.id, value);
    if (this.cache.size > CACHED_SESSIONS)
      this.cache.delete(this.cache.keys().next().value!);
    return value;
  }

  private find(id: string): HostSession | undefined {
    const cached = this.cache.get(id);
    if (cached) return this.remember(cached);
    const row = this.db
      .prepare("SELECT snapshot FROM sessions WHERE id=?")
      .get(id);
    return row
      ? this.remember(JSON.parse(String(row.snapshot)) as HostSession)
      : undefined;
  }

  session(id: string): HostSession {
    const value = this.find(id);
    if (!value) throw new Error("Session not found on this machine");
    return value;
  }

  /** The folders a session works in, without loading its transcript. */
  sessionPlace(id: string): string[] | undefined {
    const row = this.db.prepare(`SELECT projects.cwd AS project, json_extract(sessions.summary, '$.cwd') AS cwd
      FROM sessions JOIN projects ON projects.id=sessions.project_id WHERE sessions.id=?`).get(id);
    return row && [String(row.project), String(row.cwd ?? this.session(id).session.cwd)];
  }

  /** Account that owns the native conversation, independent of next-turn settings. */
  providerAccount(id: string): string | undefined {
    const row = this.db.prepare("SELECT provider_account FROM sessions WHERE id=?").get(id);
    return typeof row?.provider_account === "string" ? row.provider_account : undefined;
  }

  recordProviderAccount(id: string, account: string): void {
    this.db.prepare("UPDATE sessions SET provider_account=? WHERE id=?").run(account, id);
  }

  summaries(projectId: string): HostSessionSummary[] {
    return this.db
      .prepare("SELECT id, summary FROM sessions WHERE project_id=?")
      .all(projectId)
      .map((row) => {
        const cached = row.summary
          ? (JSON.parse(String(row.summary)) as HostSessionSummary)
          : undefined;
        if (
          cached?.model &&
          cached.needsInput !== undefined &&
          cached.providerSessionId !== undefined &&
          cached.line !== undefined
        )
          return cached;
        return this.refreshSummary(String(row.id));
      })
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  private refreshSummary(id: string): HostSessionSummary {
    const fresh = summary(this.session(id));
    this.db.prepare("UPDATE sessions SET summary=? WHERE id=?").run(JSON.stringify(fresh), id);
    return fresh;
  }

  projectActivity(): Map<string, number> {
    const rows = this.db.prepare(`SELECT project_id, MAX(json_extract(COALESCE(summary, snapshot), '$.updatedAt')) AS latest
      FROM sessions GROUP BY project_id`).all();
    return new Map(rows.map(row => [String(row.project_id), Number(row.latest)]));
  }

  /** The chats of every project that aren't archived, those that need the person
   * first, then the newest. Only the ones returned are parsed. */
  recentSummaries(limit: number, sees: (id: string, projectId: string) => boolean = () => true): HostSessionSummary[] {
    // Summaries from before this list are written again, once.
    for (const { id } of this.db
      .prepare("SELECT id FROM sessions WHERE summary IS NULL OR json_extract(summary, '$.line') IS NULL")
      .all()) {
      this.refreshSummary(String(id));
    }
    const rows = this.db.prepare(`SELECT id, project_id, summary FROM sessions
      WHERE json_extract(summary, '$.archived') IS NOT 1
      ORDER BY json_extract(summary, '$.needsInput') DESC, json_extract(summary, '$.updatedAt') DESC`).all();
    const result: HostSessionSummary[] = [];
    for (const row of rows) {
      if (result.length === limit) break;
      if (sees(String(row.id), String(row.project_id))) result.push(JSON.parse(String(row.summary)) as HostSessionSummary);
    }
    return result;
  }

  sync(id: string, revision?: number): SessionSync {
    const value = this.session(id);
    const { blockRevisions, ...snapshot } = value;
    if (revision === value.revision) return { kind: "unchanged", revision };
    if (revision === undefined || revision > value.revision || !blockRevisions)
      return { kind: "snapshot", value: snapshot };
    const {
      session: { blocks, ...session },
      ...rest
    } = snapshot;
    return {
      kind: "delta",
      base: revision,
      value: { ...rest, session },
      blockIds: blocks.map((block) => block.id),
      blocks: blocks.filter(
        (block) => (blockRevisions[block.id] ?? value.revision) > revision,
      ),
    };
  }

  sessions(projectId?: string): HostSession[] {
    const rows = projectId
      ? this.db
          .prepare("SELECT snapshot FROM sessions WHERE project_id=?")
          .all(projectId)
      : this.db.prepare("SELECT snapshot FROM sessions").all();
    return rows
      .map((row) => JSON.parse(String(row.snapshot)) as HostSession)
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** Returns the saved value, stamped with per-block change revisions. */
  save(input: HostSession, event: unknown): HostSession {
    const previous = this.find(input.session.id);
    const value = {
      ...input,
      // Older snapshots have no creation time. Preserve their last recorded
      // timestamp when they are first written by this version of the host.
      createdAt:
        input.createdAt ?? previous?.createdAt ?? previous?.updatedAt ?? input.updatedAt,
      blockRevisions: blockRevisions(previous, input),
    };
    this.db
      .prepare(
        "INSERT INTO sessions (id, project_id, snapshot, summary, provider_account) VALUES (?, ?, ?, ?, ?) ON CONFLICT(id) DO UPDATE SET snapshot=excluded.snapshot, summary=excluded.summary, provider_account=COALESCE(sessions.provider_account, excluded.provider_account)",
      )
      .run(
        value.session.id,
        value.projectId,
        JSON.stringify(value),
        JSON.stringify(summary(value)),
        value.session.providerSessionId
          ? (previous ? previous.session.providerAccountId : value.session.providerAccountId) ?? "default"
          : null,
      );
    this.db
      .prepare("INSERT INTO events VALUES (?, ?, ?)")
      .run(value.session.id, value.revision, JSON.stringify(event));
    this.db
      .prepare("DELETE FROM events WHERE session_id=? AND revision<?")
      .run(value.session.id, value.revision - 2_000);
    return this.remember(value);
  }

  updateSession(
    id: string,
    patch: { title?: string; archived?: boolean; pinned?: boolean; linkedWorkItem?: LinkedWorkItem | null },
  ): HostSessionSummary {
    return this.transaction(() => {
      const current = this.session(id);
      if (patch.title !== undefined && (!patch.title.trim() || patch.title.length > 200))
        throw new Error("Invalid session title");
      const next = this.save(
        {
          ...current,
          revision: current.revision + 1,
          archived: patch.archived ?? current.archived,
          pinned: patch.pinned ?? current.pinned,
          session: {
            ...current.session,
            ...(patch.title === undefined ? {} : { title: patch.title.trim() }),
            ...(patch.linkedWorkItem === undefined
              ? {}
              : { linkedWorkItem: patch.linkedWorkItem ?? undefined }),
          },
        },
        { type: "session.metadata", patch },
      );
      return summary(next);
    });
  }

  deleteSession(id: string): void {
    this.transaction(() => {
      const current = this.session(id);
      if (current.status === "running")
        throw new Error("Stop this session before deleting it");
      this.db.prepare("DELETE FROM events WHERE session_id=?").run(id);
      this.db.prepare("DELETE FROM sessions WHERE id=?").run(id);
      this.cache.delete(id);
    });
  }

  receipt(id: string, signature: string): CommandReceipt | undefined {
    const row = this.db.prepare("SELECT * FROM receipts WHERE id=?").get(id);
    if (!row) return undefined;
    if (row.signature !== signature)
      throw new Error("Command ID was already used with a different payload");
    return JSON.parse(String(row.receipt)) as CommandReceipt;
  }

  recordReceipt(signature: string, receipt: CommandReceipt): void {
    this.db
      .prepare("INSERT INTO receipts VALUES (?, ?, ?)")
      .run(receipt.commandId, signature, JSON.stringify(receipt));
  }

  events(
    id: string,
    after: number,
  ): { snapshot?: HostSession; events?: unknown[]; revision: number } {
    const snapshot = this.session(id);
    const rows = this.db
      .prepare(
        "SELECT revision, payload FROM events WHERE session_id=? AND revision>? ORDER BY revision",
      )
      .all(id, after);
    if (
      after > snapshot.revision ||
      (after < snapshot.revision && Number(rows[0]?.revision) !== after + 1)
    ) {
      return { snapshot, revision: snapshot.revision };
    }
    return {
      events: rows.map((row) => ({
        revision: row.revision,
        event: JSON.parse(String(row.payload)),
      })),
      revision: snapshot.revision,
    };
  }

  issueDevice(name: string): { id: string; token: string } {
    const id = randomUUID();
    const token = randomBytes(32).toString("base64url");
    this.db
      .prepare("INSERT INTO devices (id, name, hash) VALUES (?, ?, ?)")
      .run(id, name, this.hash(token));
    return { id, token };
  }

  revokeDevice(id: string): boolean {
    return (
      Number(
        this.db.prepare("DELETE FROM devices WHERE id=?").run(id).changes,
      ) > 0
    );
  }

  /** The device a token belongs to. A phone has no token, so never a phone. */
  deviceOf(token: string): HostDevice | undefined {
    const row = this.db
      .prepare("SELECT id, name FROM devices WHERE hash=?")
      .get(this.hash(token));
    return row && { id: String(row.id), name: String(row.name) };
  }

  authenticated(token: string): boolean {
    return !!this.deviceOf(token);
  }

  devices(): (HostDevice & { lastSeen?: number; joined?: number })[] {
    return this.db
      .prepare(`SELECT id, name, rights, last_seen, created_at FROM devices
        LEFT JOIN phones ON phones.device=devices.id ORDER BY created_at, name`)
      .all()
      .map((row) => ({
        ...deviceFromRow(row),
        ...(row.last_seen == null ? {} : { lastSeen: Number(row.last_seen) }),
        ...(row.created_at == null ? {} : { joined: Number(row.created_at) }),
      }));
  }

  /** A phone by its public key or its device id. */
  phone(by: { key: string } | { id: string }): HostDevice | undefined {
    const [column, value] = "key" in by ? ["key", by.key] : ["device", by.id];
    const row = this.db
      .prepare(`SELECT id, name, rights FROM phones JOIN devices ON devices.id=phones.device WHERE ${column}=?`)
      .get(value);
    return row && deviceFromRow(row);
  }

  phoneSeen(id: string): void {
    this.db.prepare("UPDATE phones SET last_seen=? WHERE device=?").run(Date.now(), id);
  }

  /** A code to show as a QR. It works once and stops working after `lifetime`,
   * or when a newer one is made: a code nobody sees any more may give other rights. */
  addPhoneCode(rights: readonly PhoneRight[], lifetime = PHONE_CODE_MS): { secret: string; expiresAt: number; lasts: number } {
    const secret = randomBytes(32).toString("base64url");
    const expiresAt = Date.now() + lifetime;
    // A used one stays as long as its phone, and a season longer: whoever made it may ask much later who used it.
    this.db.prepare(`DELETE FROM phone_codes WHERE device IS NULL
      OR (expires_at<? AND device NOT IN (SELECT device FROM phones))`).run(Date.now() - KEEP_CODES_MS);
    this.db.prepare("INSERT INTO phone_codes (secret, rights, expires_at) VALUES (?, ?, ?)")
      .run(secret, JSON.stringify(rights), expiresAt);
    return { secret, expiresAt, lasts: lifetime };
  }

  /** Stops a code, unless a phone was first: then says which, also when that one is gone again. */
  cancelPhoneCode(secret: string): { id: string; name: string } | null {
    this.db.prepare("DELETE FROM phone_codes WHERE secret=? AND device IS NULL").run(secret);
    const row = this.db.prepare("SELECT device FROM phone_codes WHERE secret=?").get(secret);
    if (!row) return null;
    const id = String(row.device);
    return this.phone({ id }) ?? { id, name: "" };
  }

  /** Codes that have not expired, newest first. Used ones too: see `usePhoneCode`. */
  phoneCodes(): string[] {
    return this.db.prepare("SELECT secret FROM phone_codes WHERE expires_at>? ORDER BY expires_at DESC LIMIT 8")
      .all(Date.now()).map((row) => String(row.secret));
  }

  /** Who used a code, also after it expired; null while it waits, undefined once it is gone. */
  phoneCodeUse(secret: string): HostDevice | null | undefined {
    const row = this.db.prepare("SELECT device FROM phone_codes WHERE secret=? AND (device IS NOT NULL OR expires_at>?)")
      .get(secret, Date.now());
    if (!row) return undefined;
    return row.device == null ? null : this.phone({ id: String(row.device) }) ?? undefined;
  }

  /** Turns a code into a phone, or gives one that is here the code's rights.
   * The same phone may use it again before it expires, because the answer to
   * the first try can get lost. */
  usePhoneCode(secret: string, key: string, name: string): HostDevice | undefined {
    return this.transaction(() => {
      const row = this.db.prepare("SELECT rights, device FROM phone_codes WHERE secret=? AND expires_at>?")
        .get(secret, Date.now());
      if (!row) return undefined;
      const known = this.phone({ key });
      if (row.device != null) return known?.id === row.device ? known : undefined;
      if (known) {
        this.db.prepare("UPDATE phones SET rights=?, created_at=? WHERE device=?")
          .run(String(row.rights), Date.now(), known.id);
        this.db.prepare("UPDATE devices SET name=? WHERE id=?").run(name, known.id);
        this.db.prepare("UPDATE phone_codes SET device=? WHERE secret=?").run(known.id, secret);
        return this.phone({ key });
      }
      // From its key: other machines know the phone here by this id, also when it left and is back.
      const id = this.hash(`phone:${key}`).replace(/^(.{8})(.{4})(.{4})(.{4})(.{12}).*$/, "$1-$2-$3-$4-$5");
      // No token hashes to this, so the phone's row can't be used over HTTP.
      this.db.prepare("INSERT INTO devices (id, name, hash) VALUES (?, ?, ?)").run(id, name, `phone:${id}`);
      this.db.prepare("INSERT INTO phones (device, key, rights, created_at) VALUES (?, ?, ?, ?)")
        .run(id, key, String(row.rights), Date.now());
      this.db.prepare("UPDATE phone_codes SET device=? WHERE secret=?").run(id, secret);
      return this.phone({ key });
    });
  }

  /** Other machines this phone was connected to from here. One it left stays, so
   * it isn't taken there again. */
  phonePlaces(id: string): PhonePlaces {
    const row = this.db.prepare("SELECT machines FROM phones WHERE device=?").get(id);
    return row?.machines ? JSON.parse(String(row.machines)) as PhonePlaces : { machines: [], unsure: [] };
  }

  setPhonePlaces(id: string, places: PhonePlaces): void {
    this.db.prepare("UPDATE phones SET machines=? WHERE device=?").run(JSON.stringify(places), id);
  }

  setPhoneRights(id: string, rights: readonly PhoneRight[]): void {
    this.db.prepare("UPDATE phones SET rights=? WHERE device=?").run(JSON.stringify(rights), id);
  }

  /** Removes a phone here, and notes where else it has to go. A place that another
   * phone here has too stays: that is the same phone, connected twice. `at`: when the person removed it, which was
   * earlier if that was on another machine. */
  removePhone(id: string, at = Date.now()): boolean {
    return this.transaction(() => {
      const { machines, unsure } = this.phonePlaces(id);
      if (!this.revokeDevice(id)) return false;
      const kept = this.devices().filter(({ rights }) => rights).flatMap((phone) => {
        const own = this.phonePlaces(phone.id);
        return [...own.machines, ...own.unsure];
      });
      const left = [...machines, ...unsure].filter((clue) => !kept.some((other) => sameClue(clue, other)));
      if (left.length) this.setPhoneRemovals([...this.phoneRemovals(), ...left.map((clue) => ({ ...clue, at }))]);
      return true;
    });
  }

  phoneRemovals(): HostPhoneRemoval[] {
    const row = this.db.prepare("SELECT value FROM metadata WHERE key='phoneRemovals'").get();
    return row ? JSON.parse(String(row.value)) as HostPhoneRemoval[] : [];
  }

  setPhoneRemovals(clues: readonly HostPhoneRemoval[]): void {
    this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('phoneRemovals', ?)")
      .run(JSON.stringify(clues));
  }

  /** Folders no phone may see, on top of the client folder. */
  hiddenFolders(): string[] {
    const row = this.db.prepare("SELECT value FROM metadata WHERE key='phoneHidden'").get();
    return row ? JSON.parse(String(row.value)) as string[] : [];
  }

  setHiddenFolders(paths: string[]): void {
    this.db.prepare("INSERT OR REPLACE INTO metadata (key, value) VALUES ('phoneHidden', ?)")
      .run(JSON.stringify([...new Set(paths)]));
  }

  private hash(token: string): string {
    return createHash("sha256").update(token).digest("hex");
  }
  close(): void {
    this.db.close();
  }
}

export function summary(value: HostSession): HostSessionSummary {
  return {
    projectId: value.projectId,
    revision: value.revision,
    runId: value.runId,
    status: value.status,
    updatedAt: value.updatedAt,
    id: value.session.id,
    cwd: value.session.cwd,
    title: value.session.title,
    harness: value.session.harness as RemoteProvider,
    model: value.session.model,
    runtimeMode: value.session.runtimeMode,
    providerSessionId: value.session.providerSessionId ?? null,
    createdAt: value.createdAt ?? value.updatedAt,
    archived: value.archived,
    pinned: value.pinned,
    accountId: value.accountId,
    movedTo: value.movedTo,
    linkedWorkItem: value.session.linkedWorkItem,
    needsInput: sessionNeedsInput(value.session),
    draft: value.session.blocks.some((block) => block.role === "user" && block.draft),
    line: chatLine(value.session, value.status === "running"),
    request: chatRequest(value.session, value.runId ?? null),
  };
}

/** Unchanged blocks keep their previous stamp. Identity is the fast path;
 * values re-read from disk fall back to a structural comparison. */
export function blockRevisions(
  previous: HostSession | undefined,
  next: HostSession,
): Record<string, number> {
  const before = new Map(
    previous?.session.blocks.map((block) => [block.id, block]),
  );
  const revisions: Record<string, number> = {};
  for (const block of next.session.blocks) {
    const old = before.get(block.id);
    const stamp = previous?.blockRevisions?.[block.id];
    revisions[block.id] =
      old &&
      stamp !== undefined &&
      (old === block || JSON.stringify(old) === JSON.stringify(block))
        ? stamp
        : next.revision;
  }
  return revisions;
}

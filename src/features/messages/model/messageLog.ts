import { sameProjectPath } from "../../projects/model/recents";

export type MessageKind = "peer" | "app" | "handback" | "all";
export type MessageStatus = "delivered" | "sent" | "failed";
export type MessageParty = {
  sessionId?: string;
  name?: string;
  cwd?: string;
  /** The sender's process: the one thing two windows both know about it. */
  pid?: number;
  /** Projects of every chat this name could mean, when it fits several. */
  maybe?: string[];
};
export type MessageEntry = {
  id: string;
  kind: MessageKind;
  at: number;
  updatedAt: number;
  from: MessageParty;
  to: MessageParty;
  text: string;
  status: MessageStatus;
  error?: string;
  key?: string;
  paired?: { send?: boolean; receive?: boolean };
};

export const MESSAGE_LOG_KEY = "monocode.messageLog.v1";
export const MESSAGE_LOG_MAX = 500;
const SEEN_KEY = "monocode.messageLog.seenAt";
const PAIR_WINDOW = 10 * 60_000;
const listeners = new Set<() => void>();
let entries: MessageEntry[] | undefined;
let storedLog: string | null = null;
let seenAt = 0;

function isObject(value: unknown): value is Record<string, unknown>
{
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isParty(value: unknown): value is MessageParty
{
  return isObject(value) && [value.name, value.sessionId, value.cwd]
    .every((part) => part === undefined || typeof part === "string")
    && (value.pid === undefined || typeof value.pid === "number")
    && (value.maybe === undefined || (Array.isArray(value.maybe) && value.maybe.every((path) => typeof path === "string")));
}

function isEntry(value: unknown): value is MessageEntry
{
  return isObject(value) && typeof value.id === "string" && value.id.length > 0
    && ["peer", "app", "handback", "all"].some((kind) => kind === value.kind)
    && ["delivered", "sent", "failed"].some((status) => status === value.status)
    && Number.isFinite(value.at) && Number.isFinite(value.updatedAt)
    && isParty(value.from) && isParty(value.to) && typeof value.text === "string"
    && (value.error === undefined || typeof value.error === "string")
    && (value.key === undefined || typeof value.key === "string")
    && (value.paired === undefined || (isObject(value.paired)
      && [value.paired.send, value.paired.receive].every((flag) => flag === undefined || typeof flag === "boolean")));
}

function party({ name, sessionId, cwd, pid, maybe }: MessageParty): MessageParty
{
  return {
    ...(name !== undefined ? { name: name.slice(0, 120) } : {}),
    ...(sessionId !== undefined ? { sessionId } : {}),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(pid !== undefined ? { pid } : {}),
    ...(maybe !== undefined ? { maybe } : {}),
  };
}

function preview(row: MessageEntry): MessageEntry
{
  return { ...row, from: party(row.from), to: party(row.to), text: row.text.slice(0, 300) };
}

function newest(rows: MessageEntry[]): MessageEntry[]
{
  return rows.sort((a, b) => b.at - a.at).slice(0, MESSAGE_LOG_MAX);
}

function decode(raw: string | null): MessageEntry[]
{
  try {
    const parsed: unknown = raw && JSON.parse(raw);
    return Array.isArray(parsed) ? newest(parsed.filter(isEntry)).map(preview) : [];
  } catch {
    return [];
  }
}

function timestamp(raw: string | null): number
{
  const at = Number(raw);
  return Number.isFinite(at) && at > 0 ? at : 0;
}

function notify(): void
{
  for (const listener of listeners) {
    listener();
  }
}

// Two windows can append from the same snapshot. Keep both additions and
// prefer a completed peer pair over either half, even in the same millisecond.
function mergeRows(remote: MessageEntry[], local: readonly MessageEntry[]): MessageEntry[]
{
  if (!remote.length || !local.length) {
    return remote;
  }
  const rows = new Map(remote.map((row) => [row.id, row]));
  const known = new Set(local.map((row) => row.id));
  for (const row of local) {
    const other = rows.get(row.id);
    if (!other && row.kind === "peer") {
      // Separate windows may have assigned different ids to the two halves.
      // Keep the stored id so the window that wrote it sees an update.
      const pair = pairPeer(Array.from(rows.values()).filter((entry) => !known.has(entry.id)), row);
      if (pair) {
        rows.set(pair.id, pair);
        continue;
      }
    }
    if (!other || row.updatedAt > other.updatedAt ||
      (row.paired?.send && row.paired.receive && !(other.paired?.send && other.paired.receive))) {
      rows.set(row.id, row);
    }
  }
  return newest(Array.from(rows.values()));
}

function onStorage(event: StorageEvent): void
{
  if (event.storageArea && event.storageArea !== localStorage) {
    return;
  }
  // Another write can land while the browser is still queuing this event.
  const latest = (key: string) => {
    try {
      if (event.storageArea || (event.key && event.newValue === null && event.oldValue === null)) {
        return localStorage.getItem(key);
      }
    } catch {
      // The event's value is still usable if storage became unavailable.
    }
    return event.newValue;
  };
  let changed = false;
  if (event.key === MESSAGE_LOG_KEY || event.key === null) {
    const raw = latest(MESSAGE_LOG_KEY);
    if (event.storageArea && event.key && raw === storedLog) {
      return;
    }
    const remote = decode(raw);
    const next = event.storageArea && event.key && event.newValue
      ? mergeRows(remote, entries ?? [])
      : remote;
    const serialized = JSON.stringify(next);
    if (event.storageArea) {
      storedLog = raw;
      if (next.some((row, index) => row !== remote[index])) {
        persist(MESSAGE_LOG_KEY, serialized);
      }
    }
    if (serialized !== JSON.stringify(entries)) {
      entries = next;
      changed = true;
    }
  }
  if (event.key === SEEN_KEY || event.key === null) {
    const next = timestamp(latest(SEEN_KEY));
    changed ||= next !== seenAt;
    seenAt = next;
  }
  if (changed) {
    notify();
  }
}

function persist(key: string, value: string): void
{
  try {
    localStorage.setItem(key, value);
    if (key === MESSAGE_LOG_KEY) {
      storedLog = value;
    }
  } catch {
    // Keep the log usable in memory when storage is blocked or full.
  }
}

let projectOf: (sessionId: string) => string | undefined = () => undefined;

/** How the log finds a session's project folder (not its worktree) for the walls. */
export function setMessageProjectResolver(resolve: (sessionId: string) => string | undefined): void
{
  projectOf = resolve;
}

/** The project folder of a session in this window, else `fallback`. */
export function messageProject(sessionId: string, fallback: string): string
{
  try {
    return projectOf(sessionId) ?? fallback;
  } catch {
    return fallback;
  }
}

type ReceiverResolver = (name: string, senderId: string | undefined) => MessageParty;
let receiverOf: ReceiverResolver = () => ({});

/** How the log finds the open chat a message was sent to by name. */
export function setMessageReceiverResolver(resolve: ReceiverResolver): void
{
  receiverOf = resolve;
}

function receiver(name: string, sessionId: string | undefined, senderId: string | undefined): MessageParty
{
  if (sessionId) {
    return { name, sessionId, cwd: messageProject(sessionId, "") || undefined };
  }
  try {
    return { ...receiverOf(name, senderId), name };
  } catch {
    return { name };
  }
}

export function messageLog(): readonly MessageEntry[]
{
  if (!entries) {
    entries = [];
    try {
      storedLog = localStorage.getItem(MESSAGE_LOG_KEY);
      entries = decode(storedLog);
      seenAt = timestamp(localStorage.getItem(SEEN_KEY));
    } catch {
      // Storage may be unavailable in this window.
    }
    if (typeof window !== "undefined") {
      window.addEventListener("storage", onStorage);
    }
  }
  return entries;
}

export function subscribeMessageLog(listener: () => void): () => void
{
  messageLog();
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function messagesSeenAt(): number
{
  messageLog();
  return seenAt;
}

export function markMessagesSeen(at = Date.now()): void
{
  if (at > messagesSeenAt()) {
    seenAt = at;
    persist(SEEN_KEY, String(at));
    notify();
  }
}

// Check for a pending cross-window update before matching or appending. Reads
// during render still return the cached snapshot without touching storage.
function rowsForWrite(): readonly MessageEntry[]
{
  const current = messageLog();
  try {
    const raw = localStorage.getItem(MESSAGE_LOG_KEY);
    if (raw !== storedLog) {
      return mergeRows(decode(raw), current);
    }
  } catch {
    // Use the in-memory log.
  }
  return current;
}

function save(value: MessageEntry): MessageEntry
{
  const current = rowsForWrite();
  const pair = pairPeer(current, value);
  const row = preview(pair ?? value);
  if (!pair && current === entries && current.length === MESSAGE_LOG_MAX && row.at < current[current.length - 1].at) {
    return row;
  }
  entries = pair
    ? current.map((entry) => entry.id === pair.id ? row : entry)
    : newest([row, ...current]);
  persist(MESSAGE_LOG_KEY, JSON.stringify(entries));
  notify();
  return row;
}

export function recordMessage(input: {
  kind: "app" | "handback" | "all";
  from: MessageParty;
  to: MessageParty;
  text: string;
  status?: MessageStatus;
  error?: string;
  at?: number;
}): MessageEntry
{
  const at = input.at ?? Date.now();
  return save({ ...input, id: crypto.randomUUID(), at, updatedAt: at, status: input.status ?? "delivered" });
}

function peerKey(body: string): string
{
  return body.trim().replace(/\s+/g, " ").slice(0, 160);
}

/** A socket address, which leads to exactly one running chat. A name may fit several. */
export function isAddress(name: string | undefined): boolean
{
  return /^(uds|unix|ipc):/.test(name ?? "");
}

function pairPeer(rows: readonly MessageEntry[], incoming: MessageEntry): MessageEntry | undefined
{
  const { kind, key, paired, status, at, from, to } = incoming;
  if (kind !== "peer" || key === undefined || status === "failed" || !!paired?.send === !!paired?.receive) {
    return;
  }
  // 2: surely the same chat, 1: can't tell, 0: ids differ. Another window's chat has no id here, only its process.
  const fit = (a: MessageParty, b: MessageParty) =>
    a.sessionId && b.sessionId ? (a.sessionId === b.sessionId ? 2 : 0)
      : a.pid !== undefined && a.pid === b.pid ? 2 : 1;
  const matches = rows.filter((row) => {
    if (row.kind !== "peer" || row.key !== key || row.status === "failed" || Math.abs(row.at - at) > PAIR_WINDOW) {
      return false;
    }
    // Two known, different senders are never the same message.
    const sameSender = !row.from.sessionId || !from.sessionId || row.from.sessionId === from.sessionId;
    // A receiver found by name is a guess (another window may have a chat with that title), so
    // a receipt from the same sender may correct it. One reached by address is certain.
    const sentTo = paired?.send ? to : row.to;
    const sameReceiver = !row.to.sessionId || !to.sessionId || row.to.sessionId === to.sessionId
      || (!isAddress(sentTo.name) && fit(row.from, from) === 2);
    return sameSender && sameReceiver && (paired?.receive
      ? row.paired?.send && !row.paired.receive
      : row.paired?.receive && !row.paired.send);
  });
  // Identical text can have several senders and receivers. Prefer the known ones.
  const score = (row: MessageEntry) => fit(row.to, to) * 3 + fit(row.from, from);
  const previous = matches.reduce<MessageEntry | undefined>(
    (best, row) => !best || score(row) > score(best) ? row : best, undefined);
  if (!previous) {
    return;
  }
  const sent = paired?.send ? incoming : previous;
  const received = paired?.receive ? incoming : previous;
  return {
    ...previous,
    from: { ...party(received.from), ...party(sent.from) },
    to: received.to,
    status: "delivered",
    updatedAt: Math.max(at, previous.at),
    paired: { send: true, receive: true },
  };
}

export function recordPeerReceive(input: {
  to: MessageParty; fromName: string; fromSessionId?: string; fromPid?: number; body: string; at?: number;
}): MessageEntry
{
  const { to, fromName, fromSessionId, fromPid, body, at = Date.now() } = input;
  return save({
    id: crypto.randomUUID(), kind: "peer", at, updatedAt: at, key: peerKey(body), text: body,
    // The sender's project keeps a client sender's message out of personal feeds.
    from: { name: fromName, sessionId: fromSessionId, pid: fromPid, cwd: fromSessionId ? messageProject(fromSessionId, "") || undefined : undefined }, to,
    paired: { receive: true }, status: "delivered",
  });
}

export function recordPeerSend(input: {
  from: MessageParty; toName: string; toSessionId?: string; body: string; ok: boolean; error?: string; at?: number;
}): MessageEntry
{
  const { from, toName, toSessionId, body, ok, error, at = Date.now() } = input;
  return save({
    id: crypto.randomUUID(), kind: "peer", at, updatedAt: at, key: peerKey(body), text: body,
    // A name or address only leads to a chat while it runs under that name, so note which one it was.
    from, to: receiver(toName, toSessionId, from.sessionId),
    paired: { send: true }, status: ok ? "sent" : "failed", error,
  });
}

export function visibleMessages<Entry extends MessageEntry>(
  entries: readonly Entry[], viewer: string | undefined, isClient: (path: string) => boolean,
): Entry[]
{
  const client = viewer !== undefined && isClient(viewer);
  return entries.filter(({ from, to }) => {
    const paths = [from, to].flatMap(({ cwd, maybe = [] }) => [cwd, ...maybe]).filter((path): path is string => !!path);
    return client
      ? paths.length > 0 && paths.every((path) => sameProjectPath(path, viewer))
      : !paths.some(isClient);
  });
}

export function unseenCount(entries: readonly MessageEntry[], seenAt: number): number
{
  return entries.filter((row) => row.kind !== "all" && row.updatedAt > seenAt).length;
}

export function resetMessageLogForTest(): void
{
  if (typeof window !== "undefined") {
    window.removeEventListener("storage", onStorage);
  }
  entries = undefined;
  storedLog = null;
  seenAt = 0;
  listeners.clear();
}

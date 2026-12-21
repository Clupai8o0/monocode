/**
 * Past conversations a Mono has set aside when starting a fresh chat.
 * A Mono's chat lives outside project folders, so its settings list these.
 */
export type PastChat = {
  id: string;
  title: string;
  at: number;
};

const KEY = "monocode:mono-past-chats";
const LEGACY_KEY = "monocode.fork.monoPastConversations";
const MAX_PER_MONO = 50;
const EMPTY: readonly PastChat[] = [];

const listeners = new Set<() => void>();
let cachedRaw: string | null | undefined;
let cachedLegacyRaw: string | null | undefined;
let cachedByMono = new Map<string, readonly PastChat[]>();

function safeGet(key: string): string | null {
  try {
    return typeof localStorage === "undefined"
      ? null
      : localStorage.getItem(key);
  } catch {
    return null;
  }
}

function safeSet(key: string, value: string): void {
  try {
    if (typeof localStorage !== "undefined") {
      localStorage.setItem(key, value);
    }
  } catch {
    // Storage blocked or full: search still finds the archived chat.
  }
}

function parseEntry(raw: unknown): PastChat | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const record = raw as { id?: unknown; title?: unknown; at?: unknown };
  if (typeof record.id !== "string" || !record.id) return null;
  if (typeof record.title !== "string") return null;
  const at =
    typeof record.at === "number" && Number.isFinite(record.at) ? record.at : 0;
  return { id: record.id, title: record.title, at };
}

function normalizeList(raw: unknown, ids: Set<string>): PastChat[] {
  if (!Array.isArray(raw)) return [];
  const deduped = new Map<string, PastChat>();
  for (const item of raw) {
    const parsed = parseEntry(item);
    if (!parsed) continue;
    ids.add(parsed.id);
    const existing = deduped.get(parsed.id);
    if (!existing || parsed.at >= existing.at) {
      deduped.set(parsed.id, parsed);
    }
  }
  return [...deduped.values()].sort((a, b) => b.at - a.at);
}

function parseRecord(raw: string | null, ids: Set<string>, legacy = false): Record<string, PastChat[]> {
  if (!raw) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
      return {};
    }
    const result: Record<string, PastChat[]> = {};
    for (const [monoId, value] of Object.entries(
      parsed as Record<string, unknown>,
    )) {
      const list = normalizeList(value, ids);
      if (list.length > 0) result[monoId] = legacy ? list.slice(0, MAX_PER_MONO) : list;
    }
    return result;
  } catch {
    return {};
  }
}

function readAll(): Record<string, PastChat[]> {
  const raw = safeGet(KEY);
  const legacyRaw = raw === null || raw !== cachedRaw ? safeGet(LEGACY_KEY) : null;
  if (raw === null && legacyRaw === null) return {};
  const ids = pastChatIds();
  const before = ids.size;
  // Older migrations capped the visible list without indexing its transcripts.
  // Recover their ids too, but never put removed rows back on a current list.
  const legacy = parseRecord(legacyRaw, ids, true);
  const all = raw === null ? legacy : parseRecord(raw, ids);
  if (ids.size !== before) safeSet(IDS_KEY, JSON.stringify([...ids]));
  if (raw === null) safeSet(KEY, JSON.stringify(all));
  return all;
}

function rebuildCache(): void {
  const raw = safeGet(KEY);
  const legacyRaw = raw === null ? safeGet(LEGACY_KEY) : null;
  if (raw === cachedRaw && (raw !== null || legacyRaw === cachedLegacyRaw)) {
    return;
  }
  const all = readAll();
  cachedRaw = safeGet(KEY);
  cachedLegacyRaw = cachedRaw === null ? safeGet(LEGACY_KEY) : null;
  cachedByMono = new Map(Object.entries(all));
}

function writeAll(all: Record<string, PastChat[]>, required = false): void {
  const serialized = JSON.stringify(all);
  if (required) localStorage.setItem(KEY, serialized);
  else safeSet(KEY, serialized);
  cachedRaw = safeGet(KEY) ?? serialized;
  cachedLegacyRaw = null;
  cachedByMono = new Map(Object.entries(all));
  for (const listener of listeners) {
    listener();
  }
}

/** Past chats for a Mono, newest first. */
export function pastChats(monoId: string, { strict = false } = {}): PastChat[] {
  if (strict) {
    // A migration must not overwrite unreadable history with an empty list.
    const raw = localStorage.getItem(KEY) ?? localStorage.getItem(LEGACY_KEY) ?? "{}";
    const lists: unknown = JSON.parse(raw);
    if (!lists || typeof lists !== "object" || Array.isArray(lists) ||
        Object.values(lists).some((list) =>
          !Array.isArray(list) || list.some((chat) => !parseEntry(chat))))
      throw new Error("Could not read every past chat");
  }
  rebuildCache();
  return [...(cachedByMono.get(monoId) ?? EMPTY)];
}

/**
 * Every chat a Mono ever set aside, kept apart from the capped lists: its
 * transcript stays in the Mono store, so reading it must know where to look.
 */
const IDS_KEY = "monocode:mono-past-chat-ids";
let cachedIdsRaw: string | null | undefined;
let cachedIds = new Set<string>();

function pastChatIds(): Set<string> {
  const raw = safeGet(IDS_KEY);
  if (raw !== cachedIdsRaw) {
    cachedIdsRaw = raw;
    try {
      const parsed: unknown = raw ? JSON.parse(raw) : [];
      cachedIds = new Set(
        Array.isArray(parsed)
          ? parsed.filter((id): id is string => typeof id === "string")
          : [],
      );
    } catch {
      cachedIds = new Set();
    }
  }
  return cachedIds;
}

/** True when this session id is a chat some Mono set aside; its transcript lives in the Mono store. */
export function isPastMonoChat(sessionId: string): boolean {
  rebuildCache();
  if (pastChatIds().has(sessionId)) return true;
  for (const chats of cachedByMono.values()) {
    if (chats.some((chat) => chat.id === sessionId)) return true;
  }
  return false;
}

/** Stable snapshot for `useSyncExternalStore`. */
export function pastChatsSnapshot(monoId: string): readonly PastChat[] {
  rebuildCache();
  return cachedByMono.get(monoId) ?? EMPTY;
}

/** A merge imports a whole list at once and must not evict either Mono's chats. */
export function rememberPastChat(monoId: string, chat: PastChat | PastChat[]): void {
  const all = readAll();
  const current = all[monoId] ?? [];
  const ids = new Set(pastChatIds());
  if (Array.isArray(chat)) {
    all[monoId] = normalizeList([...current, ...chat], ids);
    localStorage.setItem(IDS_KEY, JSON.stringify([...ids]));
    writeAll(all, true);
    return;
  }
  if (!ids.has(chat.id)) safeSet(IDS_KEY, JSON.stringify([...ids, chat.id]));
  const rest = current.filter((entry) => entry.id !== chat.id);
  all[monoId] = [chat, ...rest]
    .sort((a, b) => b.at - a.at)
    .slice(0, Math.max(MAX_PER_MONO, current.length));
  writeAll(all);
}

export function forgetPastChat(monoId: string, id: string): void {
  const all = readAll();
  const rest = (all[monoId] ?? []).filter((entry) => entry.id !== id);
  if (rest.length > 0) {
    all[monoId] = rest;
  } else {
    delete all[monoId];
  }
  writeAll(all);
}

/** A deleted chat leaves every Mono's Past conversations. */
export function forgetPastChatEverywhere(id: string): void {
  const all = readAll();
  let changed = false;
  for (const [monoId, chats] of Object.entries(all)) {
    const rest = chats.filter((entry) => entry.id !== id);
    if (rest.length === chats.length) continue;
    changed = true;
    if (rest.length > 0) {
      all[monoId] = rest;
    } else {
      delete all[monoId];
    }
  }
  if (changed) writeAll(all);
}

export function subscribePastChats(listener: () => void): () => void {
  listeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key === null || event.key === KEY || event.key === LEGACY_KEY) {
      cachedRaw = undefined;
      cachedLegacyRaw = undefined;
      listener();
    }
  };
  if (typeof window !== "undefined") {
    window.addEventListener("storage", onStorage);
  }
  return () => {
    listeners.delete(listener);
    if (typeof window !== "undefined") {
      window.removeEventListener("storage", onStorage);
    }
  };
}

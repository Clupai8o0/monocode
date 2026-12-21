import type { Session } from "../model/session";
import { liveModelRuns } from "../model/modelRuns";

/** Closed chats stay here so clicking a session card can paint without disk. */
export const SESSION_LOAD_CACHE_LIMIT = 6;
export const SESSION_LOAD_CACHE_MAX_BYTES = 12 * 1024 * 1024;

const estimatedBytes = new WeakMap<object, number>();

/**
 * A window can release an idle chat and evict its transcript before a model
 * finishes. Keep just enough to receive another report for that session.
 */
export class WindowModelRuns {
  private readonly sessions = new Map<string, Session>();

  constructor(private readonly onChange?: (sessions: Session[]) => void) {}

  get(id: string) {
    return this.sessions.get(id);
  }

  values() {
    return this.sessions.values();
  }

  forget(id: string) {
    if (this.sessions.delete(id)) this.onChange?.([...this.sessions.values()]);
  }

  prune(id: string, now: number) {
    const session = this.get(id);
    if (!session) return;
    const modelRuns = liveModelRuns(session.modelRuns, now);
    if (modelRuns.length !== session.modelRuns?.length) {
      this.remember({ ...session, modelRuns }, now);
    }
  }

  forgetProject(matches: (cwd: string) => boolean) {
    for (const [id, session] of this.sessions) {
      if (matches(session.cwd)) this.forget(id);
    }
  }

  remember(session: Session, now = Date.now()) {
    const { id, cwd, harness, model, runtimeMode, title, modelRuns } = session;
    if (!modelRuns?.some((run) => run.expiresAt > now)) {
      this.forget(id);
      return;
    }
    this.sessions.set(id, {
      id,
      cwd,
      harness,
      model,
      runtimeMode,
      title,
      modelRuns,
      orchestrationLeadId: session.orchestrationLeadId,
      ephemeral: session.ephemeral,
      blocks: [],
      modelSettings: {},
    });
    this.onChange?.([...this.sessions.values()]);
  }

  restore(session: Session, now = Date.now()): Session {
    const saved = this.get(session.id);
    if (!saved && !session.modelRuns) return session;
    const runs = liveModelRuns(saved?.modelRuns, now);
    if (!runs.length) this.forget(session.id);
    return { ...session, modelRuns: runs.length ? runs : undefined };
  }
}

/** Conservative retained-size estimate without allocating a serialized copy. */
export function estimateSessionCacheBytes(session: Session): number {
  return estimateRetainedBytes(session);
}

export function estimateRetainedBytes(value: object): number {
  const known = estimatedBytes.get(value);
  if (known != null) return known;

  let bytes = 0;
  const seen = new WeakSet<object>();
  const pending: unknown[] = [value];
  while (pending.length > 0) {
    const value = pending.pop();
    if (typeof value === "string") {
      bytes += value.length * 2;
      continue;
    }
    if (typeof value === "number") {
      bytes += 8;
      continue;
    }
    if (typeof value === "boolean") {
      bytes += 4;
      continue;
    }
    if (!value || typeof value !== "object" || seen.has(value)) continue;
    seen.add(value);

    if (Array.isArray(value)) {
      bytes += 24 + value.length * 8;
      for (const item of value) pending.push(item);
      continue;
    }

    const values = Object.values(value);
    bytes += 32 + values.length * 8;
    for (const item of values) pending.push(item);
  }

  estimatedBytes.set(value, bytes);
  return bytes;
}

export function rememberLoadedSession(
  cache: Map<string, Session>,
  session: Session,
  limit = SESSION_LOAD_CACHE_LIMIT,
  maxBytes = SESSION_LOAD_CACHE_MAX_BYTES,
) {
  cache.delete(session.id);
  // The runtime and window own live work. A released transcript can outlast both.
  if (session.modelRuns || session.jobs) {
    session = { ...session, modelRuns: undefined, jobs: undefined };
  }
  const sessionBytes = estimateSessionCacheBytes(session);
  if (limit <= 0 || sessionBytes > maxBytes) return;

  cache.set(session.id, session);
  let cacheBytes = 0;
  for (const cached of cache.values()) {
    cacheBytes += estimateSessionCacheBytes(cached);
  }
  while (cache.size > limit || cacheBytes > maxBytes) {
    const oldest = cache.keys().next().value;
    if (oldest == null) break;
    const evicted = cache.get(oldest);
    if (evicted) cacheBytes -= estimateSessionCacheBytes(evicted);
    cache.delete(oldest);
  }
}

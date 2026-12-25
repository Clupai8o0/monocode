import {
  SESSION_WATCH_MAX_MS,
  type SessionWatchParams,
  type SessionWatchResult,
} from "../src/features/connections/model/protocol";

export function checkWatch(input: unknown): SessionWatchParams {
  const params = input as SessionWatchParams;
  if (!params || typeof params !== "object" || Array.isArray(params) ||
    !params.known || typeof params.known !== "object" || Array.isArray(params.known)) {
    throw new Error("Invalid known session revisions");
  }
  const entries = Object.entries(params.known);
  // A mirrored id contains both a node id and the original session id.
  if (entries.length > 500 || entries.some(([id, revision]) =>
    id.length > (id.startsWith("node:") ? 128 + 128 + 6 : 128) || !Number.isSafeInteger(revision))) {
    throw new Error("Invalid known session revisions");
  }
  if (params.listRevision !== undefined && !Number.isSafeInteger(params.listRevision)) {
    throw new Error("Invalid list revision");
  }
  if (params.bootId !== undefined && typeof params.bootId !== "string") {
    throw new Error("Invalid boot ID");
  }
  if (params.timeoutMs !== undefined && (typeof params.timeoutMs !== "number" || !Number.isFinite(params.timeoutMs))) {
    throw new Error("Invalid watch timeout");
  }
  return params;
}

/** Each waiter owns one timer and abort listener, released on every exit path. */
export class SessionWatches {
  private waiting = new Set<{ check: () => void; stop: () => void }>();
  private closed = false;

  get size(): number {
    return this.waiting.size;
  }

  async watch(
    params: SessionWatchParams,
    signal: AbortSignal,
    current: () => SessionWatchResult,
  ): Promise<SessionWatchResult> {
    checkWatch(params);
    const timeoutMs = Math.max(0, Math.min(SESSION_WATCH_MAX_MS, params.timeoutMs ?? SESSION_WATCH_MAX_MS));
    if (this.closed) {
      throw new Error("Host is stopping");
    }
    signal.throwIfAborted();
    const differs = (result: SessionWatchResult) =>
      (params.bootId !== undefined && params.bootId !== result.bootId) ||
      params.listRevision !== result.listRevision || result.changed.length > 0;
    const initial = current();
    if (differs(initial)) {
      return initial;
    }
    return new Promise((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timer);
        signal.removeEventListener("abort", abort);
        this.waiting.delete(waiter);
      };
      const abort = () => {
        cleanup();
        reject(signal.reason);
      };
      const waiter = {
        check: () => {
          const result = current();
          if (differs(result)) {
            cleanup();
            resolve(result);
          }
        },
        stop: () => {
          cleanup();
          reject(new Error("Host is stopping"));
        },
      };
      const timer = setTimeout(() => {
        cleanup();
        resolve({ ...current(), changed: [], timedOut: true });
      }, timeoutMs);
      this.waiting.add(waiter);
      signal.addEventListener("abort", abort, { once: true });
    });
  }

  notify(): void {
    for (const waiter of this.waiting) {
      waiter.check();
    }
  }

  close(): void {
    this.closed = true;
    for (const waiter of this.waiting) {
      waiter.stop();
    }
  }
}

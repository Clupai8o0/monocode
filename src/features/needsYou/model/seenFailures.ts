/**
 * Slot 5: failed turns the user has opened, so a failure lights up once and
 * a restart doesn't light it again. Keys are `failureKey`s.
 */

const STORAGE_KEY = "monocode.needsYou.seenFailures";
const MAX_KEYS = 500;

let keys: ReadonlySet<string> | null = null;
const listeners = new Set<() => void>();

function load(): ReadonlySet<string> {
  if (keys) return keys;
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    keys = new Set(
      Array.isArray(parsed)
        ? parsed.filter((key): key is string => typeof key === "string")
        : [],
    );
  } catch {
    keys = new Set();
  }
  return keys;
}

export function seenFailures(): ReadonlySet<string> {
  return load();
}

export function subscribeSeenFailures(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Records the failures as seen; a no-op for keys already seen. */
export function markFailuresSeen(next: readonly string[]): void {
  const current = load();
  const fresh = next.filter((key) => !current.has(key));
  if (fresh.length === 0) return;
  const all = [...current, ...fresh].slice(-MAX_KEYS);
  keys = new Set(all);
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(all));
  } catch {
    // Storage full or blocked: still seen for this run.
  }
  for (const listener of [...listeners]) listener();
}

/** Tests only. */
export function resetSeenFailuresForTest(): void {
  keys = null;
}

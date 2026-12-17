export function isRecord(value: unknown): value is Record<string, unknown>
{
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Keep a stable React snapshot until the stored JSON changes. */
export function jsonStore<T>(key: string, decode: (value: unknown) => T)
{
  let raw: string | null = null;
  let snapshot = decode(null);
  const listeners = new Set<() => void>();

  function read(): T
  {
    let stored: string | null;
    try {
      stored = localStorage.getItem(key);
    } catch {
      return snapshot;
    }
    if (stored !== raw) {
      raw = stored;
      try {
        snapshot = decode(stored === null ? null : JSON.parse(stored));
      } catch {
        snapshot = decode(null);
      }
    }
    return snapshot;
  }

  function write(value: T): void
  {
    snapshot = value;
    try {
      const next = JSON.stringify(value);
      localStorage.setItem(key, next);
      raw = next;
    } catch {
      // Keep the in-memory value if storage is blocked or full.
    }
    for (const listener of listeners) {
      listener();
    }
  }

  function subscribe(listener: () => void): () => void
  {
    listeners.add(listener);
    function onStorage(event: StorageEvent)
    {
      if (event.key === key || event.key === null) {
        listener();
      }
    }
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

  return { read, write, subscribe };
}

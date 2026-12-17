// Store setters normally notify this window immediately. During a synchronous
// sync pull, publish only after all writes and read-backs have succeeded.
let pending: Array<() => void> | undefined;

export function afterStorageWrite(effect: () => void) {
  if (pending) pending.push(effect);
  else effect();
}

export function dispatchStoreEvent(event: Event) {
  afterStorageWrite(() => window.dispatchEvent(event));
}

export function batchStorageWrites<T>(write: () => T): T {
  if (pending) return write();
  const effects: Array<() => void> = [];
  pending = effects;
  let result: T;
  try {
    result = write();
  } finally {
    pending = undefined;
  }
  for (const effect of effects) effect();
  return result;
}

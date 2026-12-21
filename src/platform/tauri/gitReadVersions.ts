export type GitChange = { cwd?: string };

// Order changes when they happen, even when the event is dispatched later.
// Keep this bookkeeping off the public event detail and the Git results.
let revision = 0;
const changes = new WeakMap<GitChange, number>();
const reads = new WeakMap<Promise<unknown>, number>();

export function recordGitChange(cwd?: string): GitChange {
  const change = { cwd };
  changes.set(change, ++revision);
  return change;
}

export function gitChangeVersion(change?: GitChange): number {
  return change ? changes.get(change) ?? Infinity : revision;
}

/** An invalidated promise adopts the version of its eventual retry. */
export function recordGitRead(read: Promise<unknown>, retry?: Promise<unknown>) {
  reads.set(read, retry ? gitReadVersion(retry) : revision);
}

export function gitReadVersion(read: Promise<unknown>): number {
  return reads.get(read) ?? 0;
}

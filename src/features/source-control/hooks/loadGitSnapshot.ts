import {
  gitChangeVersion,
  gitReadVersion,
  type GitChange,
} from "../../../platform/tauri/gitReadVersions";

export type GitSnapshotEntry = {
  cwd: string;
  listeners: Set<() => void>;
  inFlight?: Promise<unknown>;
  pending?: number;
  supersededAt?: number;
};

/** A burst during a read needs one follow-up. If the platform has already
 * invalidated that read, its automatic retry is the follow-up. */
export async function loadGitSnapshot<T>(
  entry: GitSnapshotEntry,
  read: (cwd: string) => Promise<T>,
  publish: (value: T | null) => void,
  change?: GitChange,
) {
  if (entry.inFlight) {
    // A focus refresh has no mutation timestamp and always needs a new read.
    const version = change ? gitChangeVersion(change) : Infinity;
    if (version > (entry.supersededAt ?? 0)) {
      entry.pending = Math.max(entry.pending ?? 0, version);
    }
    return;
  }
  let value: T | null;
  try {
    const request = read(entry.cwd);
    entry.inFlight = request;
    value = await request;
  } catch {
    value = null;
  }
  const version = entry.pending && entry.inFlight ? gitReadVersion(entry.inFlight) : 0;
  entry.inFlight = undefined;
  const { pending, supersededAt } = entry;
  entry.pending = undefined;
  entry.supersededAt = undefined;
  if (pending && pending > version) {
    if (entry.listeners.size) void loadGitSnapshot(entry, read, publish);
  } else if (pending || supersededAt === undefined) {
    publish(value);
  }
}

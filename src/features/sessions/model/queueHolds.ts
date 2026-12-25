export type HoldOwner =
  "user" | "stop" | "failure" | "quit" | "handoff" | "continue";

export type QueueHold = {
  readonly owner: HoldOwner;
  /** Distinguishes holds of the same owner; defaults to the owner name. */
  readonly key: string;
  readonly ids: readonly string[];
  /** Order this hold was last taken in. */
  readonly seq: number;
};

export type QueueHolds = readonly QueueHold[];

/** A queue nobody touched for this long is not sent by a restart. */
export const STALE_QUEUE_MS = 24 * 60 * 60 * 1000;

/**
 * The quit hold a restart does not lift by itself: rows only the user sends
 * (Resume or Send now). The plain quit hold goes when the app is back.
 */
export const KEPT_QUIT_HOLD = "kept";

export type HoldEvent =
  | { type: "hold"; owner: HoldOwner; key?: string; ids: readonly string[] }
  | { type: "release"; owner: HoldOwner; key?: string }
  | { type: "resume" }
  | { type: "added"; id: string }
  | { type: "left"; id: string }
  | { type: "restore" };

/** Holds that also take rows added while they last. A pause the user chose
 * holds the rows waiting then: a new send still runs (plan row 1). */
export const COVERS_NEW: Readonly<Record<HoldOwner, boolean>> = {
  user: false,
  stop: false,
  failure: false,
  quit: false,
  handoff: true,
  continue: true,
};

export const STICKY: Readonly<Record<HoldOwner, boolean>> = {
  user: false,
  stop: false,
  failure: false,
  quit: false,
  handoff: true,
  continue: true,
};

export const USER_RELEASABLE: readonly HoldOwner[] = [
  "user",
  "stop",
  "failure",
  "quit",
];

function nextSeq(holds: QueueHolds): number {
  return (
    holds.reduce((max, hold) => Math.max(max, hold.seq), holds[0]?.seq ?? 0) + 1
  );
}

export function reduceHolds(holds: QueueHolds, event: HoldEvent): QueueHolds {
  const next = holds.map((hold) => ({ ...hold, ids: [...hold.ids] }));
  switch (event.type) {
    case "hold": {
      if (event.ids.length === 0 && !STICKY[event.owner]) {
        return next;
      }
      const key = event.key ?? event.owner;
      const index = next.findIndex(
        (hold) => hold.owner === event.owner && hold.key === key,
      );
      const taken = {
        owner: event.owner,
        key,
        ids: [...new Set([...(next[index]?.ids ?? []), ...event.ids])],
        seq: nextSeq(next),
      };
      return index < 0
        ? [...next, taken]
        : next.map((hold, at) => (at === index ? taken : hold));
    }
    case "release":
      return next.filter(
        (hold) =>
          hold.owner !== event.owner || hold.key !== (event.key ?? event.owner),
      );
    case "resume":
      return next.filter((hold) => !USER_RELEASABLE.includes(hold.owner));
    case "added":
      return next.map((hold) =>
        COVERS_NEW[hold.owner]
          ? { ...hold, ids: [...new Set([...hold.ids, event.id])] }
          : hold,
      );
    case "left":
      return next
        .map((hold) => ({
          ...hold,
          ids: hold.ids.filter((id) => id !== event.id),
        }))
        .filter((hold) => hold.ids.length > 0 || STICKY[hold.owner]);
    case "restore": {
      const appHolds = next.filter((hold) => STICKY[hold.owner]);
      if (appHolds.length === 0) {
        return next;
      }
      const remaining = next.filter((hold) => !STICKY[hold.owner]);
      const index = remaining.findIndex(
        (hold) => hold.owner === "quit" && hold.key === "quit",
      );
      const ids = [
        ...new Set([
          ...(remaining[index]?.ids ?? []),
          ...appHolds.flatMap((hold) => hold.ids),
        ]),
      ];
      if (ids.length === 0) {
        return remaining.filter((_hold, at) => at !== index);
      }
      const restored: QueueHold = {
        owner: "quit",
        key: "quit",
        ids,
        seq: nextSeq(next),
      };
      return index < 0
        ? [...remaining, restored]
        : remaining.map((hold, at) => (at === index ? restored : hold));
    }
  }
}

export function prune(
  holds: QueueHolds,
  waiting: readonly string[],
): QueueHolds {
  const waitingIds = new Set(waiting);
  let changed = false;
  const next = holds
    .map((hold) => {
      const ids = hold.ids.filter((id) => waitingIds.has(id));
      if (ids.length !== hold.ids.length) {
        changed = true;
      }
      return { ...hold, ids };
    })
    .filter((hold) => {
      if (hold.ids.length === 0 && !STICKY[hold.owner]) {
        changed = true;
        return false;
      }
      return true;
    });
  return changed ? next : holds;
}

export function isHeld(holds: QueueHolds, id: string): boolean {
  return holds.some((hold) => hold.ids.includes(id));
}

export function heldIds(holds: QueueHolds): string[] {
  const ordered = [...holds].sort((a, b) => a.seq - b.seq);
  return [...new Set(ordered.flatMap((hold) => hold.ids))];
}

export function coversNew(holds: QueueHolds): boolean {
  return holds.some((hold) => COVERS_NEW[hold.owner]);
}

export function userPaused(holds: QueueHolds): boolean {
  return holds.some((hold) => hold.owner === "user");
}

export function holdOwner(
  holds: QueueHolds,
  waiting: readonly string[],
): HoldOwner | undefined {
  const waitingIds = new Set(waiting);
  let latest: QueueHold | undefined;
  for (const hold of holds) {
    if (!hold.ids.some((id) => waitingIds.has(id))) {
      continue;
    }
    if (hold.owner === "user") {
      return "user";
    }
    if (!latest || hold.seq > latest.seq) {
      latest = hold;
    }
  }
  return latest?.owner;
}

export function canSendNow(holds: QueueHolds, id: string): boolean {
  return !holds.some(
    (hold) => hold.owner === "handoff" && hold.ids.includes(id),
  );
}

export function firstFree(
  holds: QueueHolds,
  queue: readonly string[],
): string | undefined {
  return queue.find((id) => !isHeld(holds, id));
}

export function fromLegacy(
  ids: readonly string[] | undefined,
  reason: "stopped" | "failed" | "quit" | "paused" | "moving" | undefined,
): QueueHolds {
  if (!ids?.length) {
    return [];
  }
  const owner =
    reason === "paused"
      ? "user"
      : reason === "stopped"
        ? "stop"
        : reason === "failed"
          ? "failure"
          : "quit";
  return [{ owner, key: owner, ids: [...new Set(ids)], seq: 1 }];
}

export function legacyReason(
  owner: HoldOwner,
): "stopped" | "failed" | "quit" | "paused" | "moving" {
  switch (owner) {
    case "user":
      return "paused";
    case "stop":
      return "stopped";
    case "failure":
      return "failed";
    case "quit":
      return "quit";
    case "handoff":
    case "continue":
      return "moving";
  }
}

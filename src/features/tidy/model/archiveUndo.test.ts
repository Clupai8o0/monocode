import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  ARCHIVE_UNDO_MS,
  archiveUndoRunning,
  archiveUndoRuns,
  archiveUndoSnapshot,
  forgetArchiveUndo,
  noteArchiveMerged,
  offerArchiveUndo,
  onArchiveUndoExpire,
  paintArchive,
  resetArchiveUndo,
  shownArchived,
  subscribeArchiveUndo,
  undoArchive,
  withArchivePaint,
} from "./archiveUndo";
import { onRestoreSnooze, publishSnoozes, snoozedUntil } from "../../snooze/model/snoozeStore";

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-06-01T00:00:00Z"));
  resetArchiveUndo();
});

afterEach(() => {
  resetArchiveUndo();
  vi.useRealTimers();
});

it("holds one archive batch for 10 seconds", () => {
  const start = Date.now();
  offerArchiveUndo([{ id: "a", index: 2 }]);
  const snap = archiveUndoSnapshot();
  expect(snap?.rows).toEqual([{ id: "a", index: 2 }]);
  expect(snap?.endsAt).toBe(start + ARCHIVE_UNDO_MS);
  expect(snap?.merged).toBe(false);
  expect(ARCHIVE_UNDO_MS).toBe(10_000);
});

it("joins a second archive and restarts the time", () => {
  offerArchiveUndo([{ id: "a", index: 1, deferFolder: true }]);
  vi.advanceTimersByTime(4_000);
  offerArchiveUndo([{ id: "b", index: 0 }]);
  const snap = archiveUndoSnapshot();
  expect(snap?.rows.map((row) => row.id)).toEqual(["a", "b"]);
  expect(snap?.rows[0].deferFolder).toBe(true);
  expect(snap?.endsAt).toBe(Date.now() + ARCHIVE_UNDO_MS);
  vi.advanceTimersByTime(ARCHIVE_UNDO_MS - 1);
  expect(archiveUndoSnapshot()?.rows.map((row) => row.id)).toEqual(["a", "b"]);
  vi.advanceTimersByTime(1);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("keeps earlier details when a later offer leaves them out", () => {
  offerArchiveUndo([{ id: "a", index: 3, deferFolder: true, merged: true }]);
  offerArchiveUndo([{ id: "a", index: 3 }]);
  const row = archiveUndoSnapshot()?.rows[0];
  expect(row?.deferFolder).toBe(true);
  expect(row?.merged).toBe(true);
  expect(archiveUndoSnapshot()?.merged).toBe(true);
});

it("undo restores every row and empties the store", async () => {
  offerArchiveUndo([{ id: "a", index: 1 }, { id: "b", index: 0 }]);
  const seen: string[] = [];
  const failed = await undoArchive(async (row) => {
    seen.push(row.id);
    return true;
  });
  expect(failed).toEqual([]);
  expect(seen).toEqual(["a", "b"]);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("offers nothing after 10 seconds", () => {
  const expired: string[][] = [];
  onArchiveUndoExpire((rows) => {
    expired.push(rows.map((row) => row.id));
  });
  offerArchiveUndo([{ id: "a", index: 0 }]);
  vi.advanceTimersByTime(ARCHIVE_UNDO_MS - 1);
  expect(archiveUndoSnapshot()).not.toBeNull();
  vi.advanceTimersByTime(1);
  expect(archiveUndoSnapshot()).toBeNull();
  expect(expired).toEqual([["a"]]);
});

it("keeps a failed restore offered and does not remove its folder", async () => {
  const expired: boolean[] = [];
  onArchiveUndoExpire((rows) => {
    expired.push(rows.some((row) => row.deferFolder === true));
  });
  offerArchiveUndo([
    { id: "a", index: 1, deferFolder: true },
    { id: "b", index: 0, deferFolder: true },
  ]);
  const failed = await undoArchive(async (row) => row.id !== "b");
  expect(failed.map((row) => row.id)).toEqual(["b"]);
  const snap = archiveUndoSnapshot();
  expect(snap?.rows.map((row) => row.id)).toEqual(["b"]);
  expect(snap?.rows[0].deferFolder).toBe(false);
  vi.advanceTimersByTime(ARCHIVE_UNDO_MS - 1);
  expect(archiveUndoSnapshot()?.rows.map((row) => row.id)).toEqual(["b"]);
  vi.advanceTimersByTime(1);
  expect(expired).toEqual([false]);
});

it("restarts the wait before a folder is removed", () => {
  const expired: string[][] = [];
  onArchiveUndoExpire((rows) => {
    expired.push(rows.map((row) => row.id));
  });
  offerArchiveUndo([{ id: "a", index: 0, deferFolder: true }]);
  vi.advanceTimersByTime(9_000);
  offerArchiveUndo([{ id: "b", index: 1, deferFolder: true }]);
  vi.advanceTimersByTime(9_000);
  expect(expired).toEqual([]);
  expect(archiveUndoSnapshot()).not.toBeNull();
  vi.advanceTimersByTime(1_000);
  expect(expired).toEqual([["a", "b"]]);
});

it("remembers a merge noted before the archive is offered", () => {
  noteArchiveMerged("a");
  offerArchiveUndo([{ id: "a", index: 2 }]);
  expect(archiveUndoSnapshot()?.merged).toBe(true);
  expect(archiveUndoSnapshot()?.rows[0].merged).toBe(true);
});

it("paints the list before the write and leaves an unpainted list alone", () => {
  const sessions = [{ id: "a", archived: false }, { id: "b", archived: true }];
  expect(withArchivePaint(sessions)).toBe(sessions);
  paintArchive(["a"], true);
  expect(shownArchived("a", false)).toBe(true);
  expect(withArchivePaint(sessions).map((row) => row.archived)).toEqual([true, true]);
  paintArchive(["a"], false);
  expect(shownArchived("a", true)).toBe(false);
  expect(withArchivePaint(sessions)).toBe(sessions);
});

it("tells listeners when the batch changes", () => {
  let calls = 0;
  const stop = subscribeArchiveUndo(() => {
    calls += 1;
  });
  offerArchiveUndo([{ id: "a", index: 0 }]);
  expect(calls).toBe(1);
  stop();
  offerArchiveUndo([{ id: "b", index: 1 }]);
  expect(calls).toBe(1);
});

it("stops painting over the saved value once the paint is old", () => {
  const sessions = [{ id: "a", archived: false }];
  paintArchive(["a"], true);
  vi.advanceTimersByTime(19_000);
  expect(shownArchived("a", false)).toBe(true);
  vi.advanceTimersByTime(2_000);
  // Another window unarchived the chat long after: the saved value wins.
  expect(shownArchived("a", false)).toBe(false);
  expect(withArchivePaint(sessions)).toBe(sessions);
});

function gate() {
  let open: (value: boolean) => void = () => {};
  const wait = new Promise<boolean>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

it("keeps a chat archived during an Undo, with its own Undo", async () => {
  offerArchiveUndo([{ id: "a" }]);
  const slow = gate();
  const restore = vi.fn(() => slow.wait);
  const run = undoArchive(restore);
  offerArchiveUndo([{ id: "b", deferFolder: true }]);
  slow.open(true);
  expect(await run).toEqual([]);
  expect(archiveUndoSnapshot()?.rows.map((row) => row.id)).toEqual(["b"]);
  const expired = vi.fn();
  onArchiveUndoExpire(expired);
  await vi.advanceTimersByTimeAsync(ARCHIVE_UNDO_MS);
  expect(expired).toHaveBeenCalledWith([expect.objectContaining({ id: "b", deferFolder: true })]);
});

it("answers a second Undo press with the first one's result", async () => {
  offerArchiveUndo([{ id: "a" }, { id: "b" }]);
  const slow = gate();
  const restore = vi.fn(() => slow.wait);
  const first = undoArchive(restore);
  const second = undoArchive(restore);
  slow.open(true);
  expect(await first).toEqual([]);
  expect(await second).toEqual([]);
  expect(restore).toHaveBeenCalledTimes(2);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("never runs the folder cleanup while an Undo is under way", async () => {
  offerArchiveUndo([{ id: "a", deferFolder: true }]);
  const expired = vi.fn();
  onArchiveUndoExpire(expired);
  const slow = gate();
  const run = undoArchive(() => slow.wait);
  offerArchiveUndo([{ id: "b" }]);
  await vi.advanceTimersByTimeAsync(ARCHIVE_UNDO_MS + 1);
  expect(expired).not.toHaveBeenCalled();
  slow.open(true);
  await run;
  await vi.advanceTimersByTimeAsync(ARCHIVE_UNDO_MS);
  expect(expired).toHaveBeenCalledTimes(1);
  expect(expired.mock.calls[0][0].map((row: { id: string }) => row.id)).toEqual(["b"]);
});

it("drops a chat that was unarchived by hand", () => {
  offerArchiveUndo([{ id: "a" }, { id: "b" }]);
  forgetArchiveUndo(["a"]);
  expect(archiveUndoSnapshot()?.rows.map((row) => row.id)).toEqual(["b"]);
  forgetArchiveUndo(["b"]);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("counts Undo presses, so a running batch can stop", async () => {
  const before = archiveUndoRuns();
  offerArchiveUndo([{ id: "a" }]);
  await undoArchive(() => true);
  expect(archiveUndoRuns()).toBe(before + 1);
});

it("puts a snooze back when the archive that deleted it is undone", async () => {
  const restored = vi.fn();
  const stop = onRestoreSnooze(restored);
  const until = Date.now() + 60_000;
  offerArchiveUndo([{ id: "a", snoozedUntil: until }, { id: "b", snoozedUntil: Date.now() - 1 }, { id: "c", snoozedUntil: until }]);
  // A later offer for the same chat, from the list, keeps the snooze.
  offerArchiveUndo([{ id: "a", index: 2 }]);
  await undoArchive(async (row) => row.id !== "c");
  expect(restored.mock.calls).toEqual([["a", until]]);
  stop();
});

it("reads a chat's snooze from what the window last published", () => {
  publishSnoozes([{ sessionId: "a", dueAt: 99 } as never]);
  expect(snoozedUntil("a")).toBe(99);
  expect(snoozedUntil("b")).toBeUndefined();
  publishSnoozes([{ sessionId: "z", dueAt: 1 } as never]);
});

it("still unarchives a chat whose folder removal was asked for in the same wait", async () => {
  const restored = vi.fn();
  const stop = onRestoreSnooze(restored);
  const until = Date.now() + 60_000;
  offerArchiveUndo([{ id: "a", snoozedUntil: until }]);
  // Tidy's Disk tab offers the same chat as a folder only.
  offerArchiveUndo([{ id: "a", disk: true }]);
  expect(archiveUndoSnapshot()?.rows[0].disk).toBeFalsy();
  // A chat that was archived before this wait stays archived: no snooze for it.
  offerArchiveUndo([{ id: "old", disk: true, snoozedUntil: until }]);
  await undoArchive(async () => true);
  expect(restored.mock.calls).toEqual([["a", until]]);
  stop();
});

it("keeps the Undo of a chat archived again while the first Undo runs", async () => {
  offerArchiveUndo([{ id: "a" }, { id: "b" }]);
  const run = undoArchive(async (row) => {
    if (row.id === "a") {
      // Unarchived, then archived again before b is back.
      forgetArchiveUndo(["a"]);
      offerArchiveUndo([{ id: "a", deferFolder: true }]);
    }
    return true;
  });
  expect(archiveUndoRunning()).toBe(true);
  await run;
  expect(archiveUndoRunning()).toBe(false);
  expect(archiveUndoSnapshot()?.rows).toEqual([expect.objectContaining({ id: "a", deferFolder: true })]);
});

it("a folder-only row offered again during an Undo does not outlive it", async () => {
  const expired = vi.fn();
  onArchiveUndoExpire(expired);
  offerArchiveUndo([{ id: "d", disk: true, deferFolder: true }]);
  await undoArchive(async (row) => {
    offerArchiveUndo([{ id: row.id, disk: true, deferFolder: true }]);
    return true;
  });
  expect(archiveUndoSnapshot()).toBeNull();
  await vi.advanceTimersByTimeAsync(ARCHIVE_UNDO_MS + 1);
  expect(expired).not.toHaveBeenCalled();
});

it("a folder-only chat archived again by hand during an Undo keeps its new Undo", async () => {
  offerArchiveUndo([{ id: "d", disk: true, deferFolder: true }]);
  await undoArchive(async (row) => {
    // Unarchived, then archived again by hand while the Undo runs.
    forgetArchiveUndo([row.id]);
    offerArchiveUndo([{ id: row.id, index: 0 }]);
    return true;
  });
  const rows = archiveUndoSnapshot()?.rows ?? [];
  expect(rows.map((row) => row.id)).toEqual(["d"]);
  expect(rows[0].disk).toBeFalsy();
});

it("shows a lone row's own label, and the plain count once a second row joins", () => {
  resetArchiveUndo();
  offerArchiveUndo([{ id: "a", label: "PR #7 merged: chat archived" }]);
  expect(archiveUndoSnapshot()?.label).toBe("PR #7 merged: chat archived");
  offerArchiveUndo([{ id: "a" }]);
  expect(archiveUndoSnapshot()?.label).toBe("PR #7 merged: chat archived");
  offerArchiveUndo([{ id: "b" }]);
  expect(archiveUndoSnapshot()?.label).toBeUndefined();
  resetArchiveUndo();
});

import { afterEach, expect, it, vi } from "vitest";
import type { PrEvent } from "../data/prWatchApi";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import {
  archiveUndoSnapshot,
  resetArchiveUndo,
  setArchiveRestorer,
  undoArchive,
} from "../../tidy/model/archiveUndo";
import {
  clearFeatureSwitchTestOverride,
  featureDef,
  featuresByGroup,
  forceAllFeaturesOn,
  isFeatureOn,
} from "../../switches/model/featureSwitches";
import {
  resetPrSettle,
  settleChoice,
  settleMergedPr,
  type SettleChat,
  type SettleDeps,
} from "./prSettle";

function row(over: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "s",
    cwd: "/repo",
    harness: "claude",
    model: "m",
    runtimeMode: "supervised",
    title: "Chat",
    createdAt: 1,
    updatedAt: 1,
    ...over,
  };
}

function chat(over: Partial<SessionSummary> = {}): SettleChat {
  return { row: row(over), saved: { id: "s", cwd: "/repo" } as Session };
}

function event(over: Partial<PrEvent> = {}): PrEvent {
  return {
    sessionId: "s",
    kind: "merged",
    repo: "acme/web",
    number: 7,
    title: "Landed",
    url: "https://github.com/acme/web/pull/7",
    head: "a".repeat(40),
    text: "",
    ...over,
  };
}

function deps(over: Partial<SettleDeps> = {}) {
  const used = {
    held: vi.fn(() => false),
    read: vi.fn(async (): Promise<SettleChat | null> => chat()),
    folderMerged: vi.fn(async () => false),
    archive: vi.fn(async () => true),
    take: vi.fn(async (): Promise<PrEvent | null> => event()),
    setting: true as boolean | undefined,
    ...over,
  };
  return used as typeof used & SettleDeps;
}

afterEach(() => {
  resetPrSettle();
  resetArchiveUndo();
  forceAllFeaturesOn(true);
});

it("chooses by the setting, then whether the chat is held, then the chat itself", () => {
  expect(settleChoice({ setting: false, held: true, chat: chat() })).toBe("drop");
  expect(settleChoice({ setting: true, held: true, chat: chat() })).toBe("wait");
  expect(settleChoice({ setting: true, held: false, chat: null })).toBe("drop");
  expect(settleChoice({ setting: true, held: false, chat: chat({ archived: true }) })).toBe("drop");
  expect(settleChoice({ setting: true, held: false, chat: chat({ pinned: true }) })).toBe("drop");
  expect(settleChoice({ setting: true, held: false, chat: chat() })).toBe("archive");
});

it("archives an idle chat, then takes the event, and offers one labelled Undo", async () => {
  const order: string[] = [];
  const used = deps({
    archive: vi.fn(async () => {
      order.push("archive");
      return true;
    }),
    take: vi.fn(async () => {
      order.push("take");
      return event();
    }),
  });
  await settleMergedPr(event(), used);
  expect(order).toEqual(["archive", "take"]);
  expect(used.archive).toHaveBeenCalledExactlyOnceWith(
    "s",
    expect.objectContaining({ quiet: true, saved: chat().saved, mergedByPr: false }),
  );
  expect(archiveUndoSnapshot()).toMatchObject({
    label: "PR #7 merged: chat archived",
    rows: [expect.objectContaining({ id: "s", deferFolder: false })],
  });
});

it("leaves the event while the chat is held, and when it cannot be read", async () => {
  const held = deps({ held: vi.fn(() => true) });
  await settleMergedPr(event(), held);
  expect(held.read).not.toHaveBeenCalled();
  expect(held.take).not.toHaveBeenCalled();

  const unread = deps({
    read: vi.fn(async () => {
      throw new Error("locked");
    }),
  });
  await settleMergedPr(event(), unread);
  expect(unread.take).not.toHaveBeenCalled();
  expect(unread.archive).not.toHaveBeenCalled();
});

it("takes and drops the event when the setting is off, or the chat is gone or pinned", async () => {
  for (const used of [
    deps({ setting: false }),
    deps({ read: vi.fn(async () => null) }),
    deps({ read: vi.fn(async () => chat({ pinned: true })) }),
  ]) {
    await settleMergedPr(event(), used);
    expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
    expect(used.archive).not.toHaveBeenCalled();
    expect(archiveUndoSnapshot()).toBeNull();
  }
});

it("tells the archive when the pull request proves the folder's work is merged", async () => {
  const folder = chat({ worktreeCwd: "/repo-wt" });
  const used = deps({
    read: vi.fn(async () => folder),
    folderMerged: vi.fn(async () => true),
  });
  await settleMergedPr(event(), used);
  expect(used.folderMerged).toHaveBeenCalledExactlyOnceWith(folder);
  expect(used.archive).toHaveBeenCalledWith("s", expect.objectContaining({ mergedByPr: true }));
  expect(archiveUndoSnapshot()?.rows).toEqual([
    expect.objectContaining({ id: "s", deferFolder: true }),
  ]);

  resetArchiveUndo();
  const plain = deps();
  await settleMergedPr(event(), plain);
  expect(plain.folderMerged).not.toHaveBeenCalled();
});

it("keeps the event when the archive is refused or throws, and gives up after three tries", async () => {
  const used = deps({ archive: vi.fn(async () => false) });
  await settleMergedPr(event(), used);
  await settleMergedPr(event(), used);
  expect(used.take).not.toHaveBeenCalled();
  expect(archiveUndoSnapshot()).toBeNull();
  await settleMergedPr(event(), used);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(used.archive).toHaveBeenCalledTimes(3);

  const thrown = deps({
    archive: vi.fn(async () => {
      throw new Error("Could not check for unmerged work");
    }),
  });
  await settleMergedPr(event(), thrown);
  expect(thrown.take).not.toHaveBeenCalled();
});

it("has the archive refuse a chat that became held while it ran", async () => {
  let held = false;
  const used = deps({
    held: vi.fn(() => held),
    archive: vi.fn(async (_id, mode) => {
      held = true;
      mode.check?.();
      return true;
    }),
  });
  await settleMergedPr(event(), used);
  expect(used.take).not.toHaveBeenCalled();
  expect(archiveUndoSnapshot()).toBeNull();
  // A chat in use is not a refusal: it is never given up on.
  for (let pass = 0; pass < 4; pass += 1) {
    held = false;
    await settleMergedPr(event(), used);
  }
  expect(used.archive).toHaveBeenCalledTimes(5);
  expect(used.take).not.toHaveBeenCalled();
});

it("leaves a chat another window runs to that window, without trying the archive", async () => {
  const used = deps({ elsewhere: vi.fn(async () => true) });
  for (let pass = 0; pass < 4; pass += 1) {
    await settleMergedPr(event(), used);
  }
  expect(used.archive).not.toHaveBeenCalled();
  expect(used.take).not.toHaveBeenCalled();

  const unknown = deps({
    elsewhere: vi.fn(async () => {
      throw new Error("could not ask");
    }),
  });
  await settleMergedPr(event(), unknown);
  expect(unknown.archive).not.toHaveBeenCalled();
  expect(unknown.take).not.toHaveBeenCalled();
});

it("offers the Undo only in the window that took the event", async () => {
  const used = deps({ take: vi.fn(async () => null) });
  await settleMergedPr(event(), used);
  expect(used.archive).toHaveBeenCalledTimes(1);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(archiveUndoSnapshot()).toBeNull();
});

it("settles one chat once while a first pass is still running", async () => {
  let finish: (done: boolean) => void = () => {};
  const used = deps({
    archive: vi.fn(() => new Promise<boolean>((resolve) => {
      finish = resolve;
    })),
  });
  const first = settleMergedPr(event(), used);
  await settleMergedPr(event(), used);
  await vi.waitFor(() => expect(used.archive).toHaveBeenCalled());
  finish(true);
  await first;
  expect(used.archive).toHaveBeenCalledOnce();
});

it("puts the chat back when the Undo is used", async () => {
  const restored: string[] = [];
  setArchiveRestorer((undone) => {
    restored.push(undone.id);
    return true;
  });
  await settleMergedPr(event(), deps());
  await undoArchive();
  expect(restored).toEqual(["s"]);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("takes a closed event and drops it", async () => {
  const used = deps();
  await settleMergedPr(event({ kind: "closed" }), used);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "closed");
  expect(used.archive).not.toHaveBeenCalled();
});

it("turns archive-on-merge on by default, beside Snooze", async () => {
  clearFeatureSwitchTestOverride();
  const feature = featureDef("prMergedSettles");
  expect(feature.defaultOn).toBe(true);
  expect(feature.label).toBe("Archive a chat when its pull request is merged");
  expect(feature.description).toBe(
    "The worktree folder is removed too when nothing in it is unsaved. Undo for 10 seconds.",
  );
  expect(isFeatureOn("prMergedSettles")).toBe(true);
  const workspace = featuresByGroup().find((group) => group.group === "Workspace");
  const ids = workspace?.features.map((item) => item.id) ?? [];
  expect(ids.indexOf("prMergedSettles")).toBe(ids.indexOf("reminders") + 1);
  const used = deps({ setting: undefined });
  await settleMergedPr(event(), used);
  expect(used.archive).toHaveBeenCalledOnce();
});

it("leaves an archived chat's event for one poll, so the window that archived it can take it", async () => {
  const used = deps({ read: vi.fn(async () => chat({ archived: true })) });
  await settleMergedPr(event(), used);
  expect(used.take).not.toHaveBeenCalled();
  await settleMergedPr(event(), used);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(used.archive).not.toHaveBeenCalled();
});

it("still offers the Undo when the take fails, and does not archive the chat again", async () => {
  const used = deps({
    take: vi.fn(async (): Promise<PrEvent | null> => {
      throw new Error("offline");
    }),
  });
  await settleMergedPr(event(), used);
  expect(archiveUndoSnapshot()?.label).toBe("PR #7 merged: chat archived");

  // The person pressed Undo: the event comes again and is only taken.
  used.take.mockResolvedValue(event());
  await settleMergedPr(event(), used);
  expect(used.archive).toHaveBeenCalledTimes(1);
  expect(used.take).toHaveBeenCalledTimes(3);
});

it("only takes the event when a chat seen archived is back by Undo", async () => {
  const read = vi.fn(async (): Promise<SettleChat | null> => chat({ archived: true }));
  const used = deps({ read });
  await settleMergedPr(event(), used);
  read.mockResolvedValue(chat());
  await settleMergedPr(event(), used);
  expect(used.archive).not.toHaveBeenCalled();
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
});

it("tries a failed take once more before it leaves the event for a later poll", async () => {
  const take = vi.fn(async (): Promise<PrEvent | null> => event());
  take.mockRejectedValueOnce(new Error("offline"));
  const used = deps({ take });
  await settleMergedPr(event(), used);
  expect(take).toHaveBeenCalledTimes(2);
  expect(archiveUndoSnapshot()?.label).toBe("PR #7 merged: chat archived");
});

import { afterEach, expect, it, vi } from "vitest";
import type { PrEvent } from "../data/prWatchApi";
import {
  archiveUndoSnapshot,
  resetArchiveUndo,
  setArchiveRestorer,
} from "../../tidy/model/archiveUndo";
import { publishQueuedChats } from "../../tidy/model/settled";
import {
  clearFeatureSwitchTestOverride,
  featureDef,
  featuresByGroup,
  forceAllFeaturesOn,
  isFeatureOn,
} from "../../switches/model/featureSwitches";
import { settleDecision, settleMergedPr, type SettleChat, type SettleDeps } from "./prSettle";

function chat(over: Partial<SettleChat> = {}): SettleChat {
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

function deps(over: Partial<SettleDeps> = {}): SettleDeps & {
  archive: ReturnType<typeof vi.fn>;
  take: ReturnType<typeof vi.fn>;
  toast: ReturnType<typeof vi.fn>;
} {
  const row = chat();
  const take = vi.fn(async () => event());
  const archive = vi.fn(async () => true);
  const toast = vi.fn();
  return {
    chats: [row],
    reread: async () => row,
    archive,
    take,
    toast,
    setting: true,
    ...over,
  };
}

afterEach(() => {
  publishQueuedChats([]);
  resetArchiveUndo();
  forceAllFeaturesOn(true);
});

it("drops a merged pull request when the setting is off", () => {
  expect(settleDecision(chat(), false)).toBe("drop");
});

it("waits while the chat is being read, working, queued, or needs the person", () => {
  const row = chat();
  expect(settleDecision(chat({ reading: true }), true)).toBe("wait");
  expect(settleDecision(chat({ working: true }), true)).toBe("wait");
  expect(settleDecision(chat({ queued: true }), true)).toBe("wait");
  expect(settleDecision(chat({ needsYou: true }), true)).toBe("wait");
  publishQueuedChats(["s"]);
  expect(settleDecision(row, true)).toBe("wait");
  publishQueuedChats([]);
  expect(settleDecision(row, true)).toBe("archive");
  expect(settleDecision(chat({ working: true }), false)).toBe("drop");
});

it("drops an archived chat, and leaves one this window does not have", () => {
  expect(settleDecision(chat({ archived: true }), true)).toBe("drop");
  expect(settleDecision(null, true)).toBe("wait");
  expect(settleDecision(null, false)).toBe("drop");
});

it("leaves a merged event for the window that has the chat", async () => {
  const used = deps({ chats: [] });
  await settleMergedPr(event(), used);
  expect(used.take).not.toHaveBeenCalled();
  expect(used.archive).not.toHaveBeenCalled();
});

it("leaves a merged event when the chat turned busy or went missing since the list", async () => {
  const busy = deps({ reread: async () => chat({ working: true }) });
  await settleMergedPr(event(), busy);
  expect(busy.take).not.toHaveBeenCalled();
  expect(busy.archive).not.toHaveBeenCalled();

  const gone = deps({ reread: async () => null });
  await settleMergedPr(event(), gone);
  expect(gone.take).not.toHaveBeenCalled();
  expect(gone.archive).not.toHaveBeenCalled();

  const archived = deps({ reread: async () => chat({ archived: true }) });
  await settleMergedPr(event(), archived);
  expect(archived.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(archived.archive).not.toHaveBeenCalled();
});

it("archives an idle chat when the setting is on", () => {
  expect(settleDecision(chat(), true)).toBe("archive");
});

it("takes a merged event and archives only the window that receives it", async () => {
  const idle = chat();
  const used = deps({
    chats: [idle],
    reread: async () => idle,
  });
  await settleMergedPr(event(), used);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(used.archive).toHaveBeenCalledWith("s", { quiet: true, saved: idle });
  expect(used.toast).toHaveBeenCalledOnce();
  expect(used.toast.mock.calls[0][0]).toBe("PR #7 merged: chat archived");

  const lost = deps({ take: vi.fn(async () => null) });
  await settleMergedPr(event(), lost);
  expect(lost.archive).not.toHaveBeenCalled();
  expect(lost.toast).not.toHaveBeenCalled();
});

it("leaves a merged event in place while the chat must wait", async () => {
  const used = deps({ chats: [chat({ working: true })] });
  await settleMergedPr(event(), used);
  expect(used.take).not.toHaveBeenCalled();
  expect(used.archive).not.toHaveBeenCalled();
  expect(used.toast).not.toHaveBeenCalled();
});

it("takes a merged event and does nothing when the chat is archived or the setting is off", async () => {
  const archived = deps({ chats: [chat({ archived: true })] });
  await settleMergedPr(event(), archived);
  expect(archived.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(archived.archive).not.toHaveBeenCalled();

  const off = deps({ setting: false });
  await settleMergedPr(event(), off);
  expect(off.take).toHaveBeenCalledExactlyOnceWith("s", "merged");
  expect(off.archive).not.toHaveBeenCalled();
  expect(off.toast).not.toHaveBeenCalled();
});

it("shows no toast when the archive is refused", async () => {
  const refused = deps({ archive: vi.fn(async () => false) });
  await settleMergedPr(event(), refused);
  expect(refused.take).toHaveBeenCalledOnce();
  expect(refused.toast).not.toHaveBeenCalled();
  expect(archiveUndoSnapshot()).toBeNull();

  const held = deps({
    reread: async () => chat({ needsYou: true }),
  });
  await settleMergedPr(event(), held);
  expect(held.take).not.toHaveBeenCalled();
  expect(held.archive).not.toHaveBeenCalled();
  expect(held.toast).not.toHaveBeenCalled();
});

it("offers the archive undo, and the toast undo runs it", async () => {
  const restored: string[] = [];
  setArchiveRestorer((row) => {
    restored.push(row.id);
    return true;
  });
  const folder = chat({ cwd: "/repo", worktreeCwd: "/repo-wt" });
  const used = deps({
    chats: [folder],
    reread: async () => folder,
  });
  await settleMergedPr(event(), used);
  expect(archiveUndoSnapshot()?.rows).toEqual([
    expect.objectContaining({ id: "s", deferFolder: true }),
  ]);
  await used.toast.mock.calls[0][1]();
  expect(restored).toEqual(["s"]);
  expect(archiveUndoSnapshot()).toBeNull();
});

it("takes a closed event and drops it", async () => {
  const used = deps();
  await settleMergedPr(event({ kind: "closed" }), used);
  expect(used.take).toHaveBeenCalledExactlyOnceWith("s", "closed");
  expect(used.archive).not.toHaveBeenCalled();
  expect(used.toast).not.toHaveBeenCalled();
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
  const ids = workspace?.features.map((row) => row.id) ?? [];
  expect(ids.indexOf("prMergedSettles")).toBe(ids.indexOf("reminders") + 1);
  const idle = chat();
  const used = deps({ chats: [idle], reread: async () => idle, setting: undefined });
  await settleMergedPr(event(), used);
  expect(used.archive).toHaveBeenCalledOnce();
});

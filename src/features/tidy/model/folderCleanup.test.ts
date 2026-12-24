// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { listWorktrees } from "../../source-control/model/worktrees";
import { resolveProjectLocation } from "../../../platform/tauri/fs";
import { deferFolderCleanup, folderBeingRemoved, removeFolders, restoreTidyFolder, UNDO_MS } from "./folderCleanup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../sessions/data/sessionStore", () => ({ peekSession: vi.fn() }));
vi.mock("../../source-control/model/worktrees", () => ({ listWorktrees: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({
  notifyGitChanged: vi.fn(),
  resolveProjectLocation: vi.fn(),
}));

const row = { id: "a", cwd: "/repo", worktreeCwd: "/tree", branch: "mc/x" } as SessionSummary;
const tree = { path: "/tree", branch: "mc/x", sessionIds: ["a", "b"] };
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(peekSession).mockResolvedValue({ ...row, mergeTarget: "integration" } as never);
  vi.mocked(listWorktrees).mockResolvedValue({ worktrees: [tree] } as never);
  vi.mocked(invoke).mockResolvedValue(tree);
  vi.mocked(resolveProjectLocation).mockResolvedValue({ path: "/tree" } as never);
});
afterEach(() => {
  vi.useRealTimers();
  vi.resetAllMocks();
  localStorage.clear();
});

it("only removes once the toast expires, rechecking even the just-archived chat", async () => {
  const expire = vi.fn(() => removeFolders([row, { ...row, id: "b" }]));
  deferFolderCleanup(expire);
  await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
  expect(invoke).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  expect(expire).toHaveBeenCalledOnce();
  expect(invoke).toHaveBeenCalledExactlyOnceWith("worktree_remove_if_safe", {
    cwd: "/repo", path: "/tree", mergeTarget: "integration", exceptSessionIds: [],
    branch: tree.branch, sessionIds: tree.sessionIds,
  });
});

it("Undo cancels before waiting for unarchive, even if restoring is slow", async () => {
  const undo = deferFolderCleanup(() => removeFolders([row]));
  await vi.advanceTimersByTimeAsync(UNDO_MS - 1);
  undo();
  await vi.advanceTimersByTimeAsync(UNDO_MS * 2);
  expect(invoke).not.toHaveBeenCalled();
});

it.each(["locked", "3 uncommitted files", "branch not merged into main",
  "another open chat uses it", "a terminal or agent is using it"])(
  "surfaces a last-minute refusal without a force retry: %s", async (reason) => {
    vi.mocked(invoke).mockRejectedValueOnce(reason);
    expect(await removeFolders([row])).toEqual({ a: reason });
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(localStorage.length).toBe(0);
  },
);

it("reports a partial removal and keeps both restore markers through a refused restore", async () => {
  const partialReason = "partly removed: permission denied";
  vi.mocked(invoke).mockResolvedValueOnce({ sessionIds: tree.sessionIds, projectCwd: row.cwd, partialReason });
  expect(await removeFolders([row])).toEqual({ a: partialReason });
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  vi.mocked(invoke).mockRejectedValueOnce("The folder /tree was only partly removed");
  await expect(restoreTidyFolder("a", vi.fn())).rejects.toContain("partly removed");
  expect(localStorage.length).toBe(2);
  await restoreTidyFolder("b", vi.fn());
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["b"],
  });
  expect(localStorage.length).toBe(1);
  expect(localStorage.getItem("monocode.tidy.restore.a")).not.toBeNull();
});

it("uses the kept branch only for the chat being opened, even with a shared marker", async () => {
  expect(await removeFolders([row])).toEqual({});
  vi.mocked(peekSession).mockResolvedValue({ ...row, id: "b", branch: undefined, worktreeRemoved: true } as never);
  const invalidate = vi.fn();
  await restoreTidyFolder("b", invalidate);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["b"],
  });
  expect(invalidate).toHaveBeenCalledExactlyOnceWith("b");
  expect(localStorage.length).toBe(1);
});

it("leaves a chat detached in another window for its own reopen after a failed restore", async () => {
  await removeFolders([row]);
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  vi.mocked(invoke).mockRejectedValueOnce("branch in use");
  const invalidate = vi.fn();
  await expect(restoreTidyFolder("a", invalidate)).rejects.toBe("branch in use");

  vi.mocked(invoke).mockResolvedValueOnce({ ...tree, sessionIds: ["b"] });
  await restoreTidyFolder("b", invalidate);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["b"],
  });
  expect(invalidate).not.toHaveBeenCalledWith("a");
  expect(localStorage.getItem("monocode.tidy.restore.a")).not.toBeNull();
  await restoreTidyFolder("a", invalidate);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["a"],
  });
  expect(localStorage.length).toBe(0);
});

it("leaves a formerly shared chat with a newer marker on a different branch alone", async () => {
  await removeFolders([row]);
  const newer = JSON.stringify({ path: "/tree", branch: "mc/y", sessionIds: ["b"] });
  localStorage.setItem("monocode.tidy.restore.b", newer);
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  await restoreTidyFolder("a", vi.fn());
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["a"],
  });
  expect(localStorage.getItem("monocode.tidy.restore.b")).toBe(newer);
});

it("restores a legacy marker for only the chat being opened", async () => {
  localStorage.setItem("monocode.tidy.restore.a", JSON.stringify({ path: "/tree", branch: "mc/x" }));
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  await restoreTidyFolder("a", vi.fn());
  expect(invoke).toHaveBeenCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["a"],
  });
});

it.each([true, false])("guards the root and descendants until native removal settles (success %s)", async (ok) => {
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve, reject) => {
    finish = () => ok ? resolve(tree) : reject("busy");
  }));
  const pending = removeFolders([row]);
  await vi.advanceTimersByTimeAsync(0);
  expect(folderBeingRemoved("/tree/")).toBe(true);
  expect(folderBeingRemoved("/tree/sub/file")).toBe(true);
  expect(folderBeingRemoved("/tree-other")).toBe(false);
  expect(await removeFolders([row])).toHaveProperty("a");
  expect(invoke).toHaveBeenCalledOnce();
  finish();
  await pending;
  expect(folderBeingRemoved("/tree")).toBe(false);
});

it("keeps the folder when a chat was reopened while Undo was offered", async () => {
  expect(await removeFolders([row], (id) => id === "b")).toEqual({
    a: "another open chat uses it",
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("has nothing to say about a folder that was already deleted", async () => {
  vi.mocked(resolveProjectLocation).mockResolvedValue(null);
  vi.mocked(listWorktrees).mockResolvedValue({ worktrees: [] } as never);
  expect(await removeFolders([row])).toEqual({});
  expect(invoke).not.toHaveBeenCalled();
});

it("never removes a replacement worktree on a different branch", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({ worktrees: [{ ...tree, branch: "mc/new" }] } as never);
  expect(await removeFolders([row])).toHaveProperty("a");
  expect(invoke).not.toHaveBeenCalled();
});

it("restores simultaneous siblings separately and shares a retry for the same chat", async () => {
  await removeFolders([row]);
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  vi.mocked(invoke).mockRejectedValueOnce("branch in use");
  await expect(restoreTidyFolder("a", vi.fn())).rejects.toBe("branch in use");
  let finish!: () => void;
  vi.mocked(invoke).mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ ...tree, sessionIds: ["a"] });
  }));
  const pending = Promise.all(["a", "b", "a"].map((id) => restoreTidyFolder(id, vi.fn())));
  await vi.advanceTimersByTimeAsync(0);
  expect(invoke).toHaveBeenCalledTimes(3);
  finish();
  await pending;
  expect(invoke).toHaveBeenCalledTimes(4);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x", sessionIds: ["b"],
  });
  expect(localStorage.length).toBe(0);
});

it("tries a sibling's newer branch even if a simultaneous restore fails", async () => {
  await removeFolders([row]);
  localStorage.setItem("monocode.tidy.restore.b", JSON.stringify({ path: "/tree", branch: "mc/y" }));
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  vi.mocked(invoke).mockRejectedValueOnce("branch in use");
  const results = await Promise.allSettled(["a", "a", "b"].map((id) => restoreTidyFolder(id, vi.fn())));
  expect(results.map((result) => result.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  expect(invoke).toHaveBeenCalledTimes(3);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/y", sessionIds: ["b"],
  });
  expect(localStorage.getItem("monocode.tidy.restore.a")).not.toBeNull();
  expect(localStorage.getItem("monocode.tidy.restore.b")).toBeNull();
});

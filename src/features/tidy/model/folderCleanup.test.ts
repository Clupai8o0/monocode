// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { peekSession, type SessionSummary } from "../../sessions/data/sessionStore";
import { listWorktrees } from "../../source-control/model/worktrees";
import { deferFolderCleanup, removeFolders, restoreTidyFolder, UNDO_MS } from "./folderCleanup";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../sessions/data/sessionStore", () => ({ peekSession: vi.fn() }));
vi.mock("../../source-control/model/worktrees", () => ({ listWorktrees: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({ notifyGitChanged: vi.fn() }));

const row = { id: "a", cwd: "/repo", worktreeCwd: "/tree", branch: "mc/x" } as SessionSummary;
const tree = { path: "/tree", branch: "mc/x", sessionIds: ["a", "b"] };
beforeEach(() => {
  vi.useFakeTimers();
  vi.mocked(peekSession).mockResolvedValue({ ...row, mergeTarget: "integration" } as never);
  vi.mocked(listWorktrees).mockResolvedValue({ worktrees: [tree] } as never);
  vi.mocked(invoke).mockResolvedValue(tree);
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

it("restores from the kept branch even though detaching cleared it from both chats", async () => {
  expect(await removeFolders([row])).toEqual({});
  vi.mocked(peekSession).mockResolvedValue({ ...row, id: "b", branch: undefined, worktreeRemoved: true } as never);
  const invalidate = vi.fn();
  await restoreTidyFolder("b", invalidate);
  expect(invoke).toHaveBeenLastCalledWith("git_worktree_restore", {
    cwd: "/repo", path: "/tree", branch: "mc/x",
  });
  expect(invalidate).toHaveBeenCalledWith("a");
  expect(invalidate).toHaveBeenCalledWith("b");
  expect(localStorage.length).toBe(0);
});

it("keeps the folder when a chat was reopened while Undo was offered", async () => {
  expect(await removeFolders([row], (id) => id === "b")).toEqual({
    a: "another open chat uses it",
  });
  expect(invoke).not.toHaveBeenCalled();
});

it("never removes a replacement worktree on a different branch", async () => {
  vi.mocked(listWorktrees).mockResolvedValue({ worktrees: [{ ...tree, branch: "mc/new" }] } as never);
  expect(await removeFolders([row])).toHaveProperty("a");
  expect(invoke).not.toHaveBeenCalled();
});

it("shares a restore between simultaneous opens and keeps the branch for a retry", async () => {
  await removeFolders([row]);
  vi.mocked(peekSession).mockResolvedValue({ ...row, worktreeRemoved: true } as never);
  vi.mocked(invoke).mockRejectedValueOnce("branch in use");
  await expect(restoreTidyFolder("a", vi.fn())).rejects.toBe("branch in use");
  await Promise.all(["a", "b"].map((id) => restoreTidyFolder(id, vi.fn())));
  expect(invoke).toHaveBeenCalledTimes(3);
});

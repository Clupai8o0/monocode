// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { notifyDirsChanged } from "../../files/model/fileTree";
import { sessionReviewCache } from "../../sessions/model/sessionReviewCache";
import { useGitFileStatuses } from "./useGitFileStatuses";
import { useProjectBranches } from "./useProjectBranches";
import { useProjectDiffStats } from "./useProjectDiffStats";
import { useProjectWorktrees } from "./useProjectWorktrees";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

it("starts no Git read for folder B when a tool finishes in folder A", async () => {
  function Project({ cwd }: { cwd: string }) {
    useProjectDiffStats(cwd, true);
    useProjectBranches(cwd, true);
    useGitFileStatuses(cwd, true);
    useProjectWorktrees(cwd);
    return null;
  }
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    if (command === "git_diff_stats") {
      return { files: 1, additions: 2, deletions: 0 };
    }
    if (command === "git_branches") return { branches: [] };
    return { files: [] };
  });
  const root = createRoot(document.createElement("div"));
  const folders = ["/repo", "/repo-b"];
  vi.useFakeTimers();
  const stops = folders.map((cwd) =>
    sessionReviewCache.subscribe(cwd, cwd, undefined, vi.fn()),
  );
  try {
    await act(async () => {
      root.render(folders.map((cwd) => createElement(Project, { key: cwd, cwd })));
    });
    expect(invoke).toHaveBeenCalledTimes(10);
    vi.mocked(invoke).mockClear();
    await act(async () => {
      notifyGitChanged({ cwd: "/repo" });
      notifyDirsChanged();
      await vi.advanceTimersByTimeAsync(2000);
    });
    expect(vi.mocked(invoke).mock.calls).toEqual([
      ["git_diff_stats", { cwd: "/repo" }],
      ["git_branches", { cwd: "/repo" }],
      ["git_diff_index", { cwd: "/repo" }],
      ["git_worktrees", { cwd: "/repo" }],
      ["session_checkpoint_status", { sessionId: "/repo", cwd: "/repo" }],
    ]);
  } finally {
    stops.forEach((stop) => stop());
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it("does not queue another read when the pending stats and index already retry", async () => {
  function Project() {
    useProjectDiffStats("/pending", true);
    useGitFileStatuses("/pending", true);
    return null;
  }
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    await waiting;
    return command === "git_diff_stats"
      ? { files: 1, additions: 1, deletions: 0 }
      : { files: [] };
  });
  const root = createRoot(document.createElement("div"));
  vi.useFakeTimers();
  try {
    await act(async () => root.render(createElement(Project)));
    expect(invoke).toHaveBeenCalledTimes(2);
    await act(async () => {
      notifyGitChanged({ cwd: "/pending" });
      vi.advanceTimersByTime(400);
      finish();
    });
    expect(invoke).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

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
import { applyProjectDiffStats, useProjectDiffStats } from "./useProjectDiffStats";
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

it("rechecks file statuses when focus returns during a read", async () => {
  const cwd = "/refocused";
  function Project() {
    return useGitFileStatuses(cwd, true).files.size;
  }
  let finish!: (value: unknown) => void;
  vi.mocked(invoke).mockReset()
    .mockImplementationOnce(() => new Promise((resolve) => {
      finish = resolve;
    }))
    .mockResolvedValue({ files: [{ path: "/refocused/new", status: "added" }] });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Project)));
    await act(async () => {
      window.dispatchEvent(new Event("focus"));
      finish({ files: [] });
    });
    expect(container.textContent).toBe("1");
  } finally {
    act(() => root.unmount());
  }
});

it("queues one refresh when a published index overtakes pending Git reads", async () => {
  const cwd = "/published";
  const path = `${cwd}/file.ts`;
  const seen: string[] = [];
  function Project() {
    const files = useGitFileStatuses(cwd, true).files;
    const branch = useProjectBranches(cwd, true);
    const stats = useProjectDiffStats(cwd, true);
    seen.push([files.get(path), branch?.current, stats?.additions].join("/"));
    return null;
  }
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  let changed = false;
  vi.mocked(invoke).mockReset().mockImplementation(async (command) => {
    const stale = !changed;
    if (stale) await waiting;
    if (command === "git_branches") return { current: stale ? "old" : "new", branches: [] };
    if (command === "git_diff_stats") return { files: 1, additions: stale ? 1 : 2, deletions: 0 };
    return { files: [{ path, status: stale ? "added" : "modified" }] };
  });
  const root = createRoot(document.createElement("div"));
  try {
    await act(async () => root.render(createElement(Project)));
    await act(async () => {
      changed = true;
      notifyGitChanged({ cwd, invalidatePending: false });
      notifyGitChanged({ cwd, invalidatePending: false });
    });
    expect(invoke).toHaveBeenCalledTimes(3);
    await act(async () => finish());
    expect(seen.at(-1)).toBe("modified/new/2");
    expect(seen.join(" ")).not.toMatch(/added|old|\/1/);
    expect(invoke).toHaveBeenCalledTimes(6);
  } finally {
    act(() => root.unmount());
  }
});

it.each(["agent", "user"])("shares a pending stats and index retry for %s changes", async (source) => {
  const cwd = `/pending-${source}`;
  function Project() {
    useProjectDiffStats(cwd, true);
    useGitFileStatuses(cwd, true);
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
      if (source === "agent") {
        notifyGitChanged({ cwd });
        vi.advanceTimersByTime(400);
      } else {
        notifyGitChanged();
        notifyGitChanged();
      }
      finish();
    });
    expect(invoke).toHaveBeenCalledTimes(4);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it.each([false, true])("shares the retry unless a newer index was published (published: %s)", async (published) => {
  const cwd = "/retrying";
  function Project() {
    return useProjectBranches(cwd, true)?.current;
  }
  let finish!: () => void;
  const waiting = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke).mockReset()
    .mockImplementationOnce(async () => {
      await waiting;
      return { current: "old", branches: [] };
    })
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { current: "new", branches: [] };
    })
    .mockResolvedValue({ current: "later", branches: [] });
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.useFakeTimers();
  try {
    await act(async () => root.render(createElement(Project)));
    await act(async () => {
      notifyGitChanged({ cwd });
      finish();
      await vi.advanceTimersByTimeAsync(100);
      if (published) notifyGitChanged({ cwd, invalidatePending: false });
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(container.textContent).toBe(published ? "later" : "new");
    expect(invoke).toHaveBeenCalledTimes(published ? 3 : 2);
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it("keeps newer panel stats when an older debounced retry finishes", async () => {
  const cwd = "/delayed-stats";
  function Project() {
    return useProjectDiffStats(cwd, true)?.additions;
  }
  let finish!: () => void;
  vi.mocked(invoke).mockReset()
    .mockImplementationOnce(() => new Promise<void>((resolve) => {
      finish = resolve;
    }))
    .mockImplementationOnce(async () => {
      await new Promise((resolve) => setTimeout(resolve, 500));
      return { files: 1, additions: 1, deletions: 0 };
    });
  const container = document.createElement("div");
  const root = createRoot(container);
  vi.useFakeTimers();
  try {
    await act(async () => root.render(createElement(Project)));
    await act(async () => {
      notifyGitChanged({ cwd });
      finish();
      await vi.advanceTimersByTimeAsync(100);
      applyProjectDiffStats(cwd, { files: 1, additions: 2, deletions: 0 });
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(container.textContent).toBe("2");
  } finally {
    act(() => root.unmount());
    vi.useRealTimers();
  }
});

it("accepts a retry after a newer mutation supersedes stats from the panel", async () => {
  const cwd = "/panel-stats";
  function Project() {
    return useProjectDiffStats(cwd, true)?.additions;
  }
  let finish!: (stats: unknown) => void;
  vi.mocked(invoke).mockReset()
    .mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }))
    .mockResolvedValue({ files: 1, additions: 3, deletions: 0 });
  const container = document.createElement("div");
  const root = createRoot(container);
  try {
    await act(async () => root.render(createElement(Project)));
    await act(async () => {
      applyProjectDiffStats(cwd, { files: 1, additions: 2, deletions: 0 });
      notifyGitChanged();
      finish({ files: 1, additions: 1, deletions: 0 });
    });
    expect(container.textContent).toBe("3");
    expect(invoke).toHaveBeenCalledTimes(2);
  } finally {
    act(() => root.unmount());
  }
});

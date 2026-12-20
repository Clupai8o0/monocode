// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { useAutoWorktree } from "../../../fork/autoWorktree/useAutoWorktree";
import { useProjectBranchesState } from "./useProjectBranches";
import { useProjectWorktrees } from "./useProjectWorktrees";

const mocks = vi.hoisted(() => ({
  gitBranches: vi.fn(),
  listWorktrees: vi.fn(),
  gitChanged: new Set<() => void>(),
}));

vi.mock("../../../platform/tauri/fs", () => ({
  gitBranches: mocks.gitBranches,
  subscribeGitChanged: (listener: () => void) => {
    mocks.gitChanged.add(listener);
    return () => mocks.gitChanged.delete(listener);
  },
}));

vi.mock("../model/worktrees", () => ({
  listWorktrees: mocks.listWorktrees,
}));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;

async function mount(element: ReturnType<typeof createElement>) {
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root?.render(element);
  });
}

async function gitChanged() {
  await act(async () => {
    for (const listener of mocks.gitChanged) listener();
  });
}

afterEach(async () => {
  await act(async () => {
    root?.unmount();
  });
  root = undefined;
  mocks.gitBranches.mockReset();
  mocks.listWorktrees.mockReset();
  mocks.gitChanged.clear();
});

const branches = (current: string) => ({
  current,
  detached: false,
  branches: [{ name: current, current: true, remote: false }],
});

describe("useProjectBranchesState", () => {
  function Branches({ cwd }: { cwd: string }) {
    useProjectBranchesState(cwd, true);
    return null;
  }

  it("reads again when git changes during a read, once", async () => {
    let finish!: (value: unknown) => void;
    mocks.gitBranches.mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    mocks.gitBranches.mockResolvedValue(branches("after"));
    await mount(createElement(Branches, { cwd: "/during-a-read" }));
    expect(mocks.gitBranches).toHaveBeenCalledTimes(1);

    await gitChanged();
    await gitChanged();
    expect(mocks.gitBranches).toHaveBeenCalledTimes(1);

    await act(async () => {
      finish(branches("before"));
    });
    expect(mocks.gitBranches).toHaveBeenCalledTimes(2);
  });

  it("does not read again for a read nobody interrupted", async () => {
    mocks.gitBranches.mockResolvedValue(branches("main"));
    await mount(createElement(Branches, { cwd: "/quiet" }));
    await act(async () => {});
    expect(mocks.gitBranches).toHaveBeenCalledTimes(1);
  });
});

describe("useProjectWorktrees", () => {
  const list = (dirty: boolean | null) => ({
    worktrees: [{ path: "/repo", branch: "main", dirty }],
    defaultRoot: "/worktrees",
  });

  it("shares reads within each status mode and keeps their results separate", async () => {
    const cwd = "/repo-status";
    let seen: unknown[] = [];
    function Worktrees() {
      seen = [
        useProjectWorktrees(cwd).data,
        useProjectWorktrees(cwd, true, "all").data,
        useProjectWorktrees(cwd).data,
      ];
      return null;
    }
    mocks.listWorktrees.mockImplementation(async (_, status) =>
      list(status === "all" ? true : null),
    );
    await mount(createElement(Worktrees));
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(seen).toEqual([list(null), list(true), list(null)]);
    await gitChanged();
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(4);
  });

  it("re-renders only when a reload finds something new", async () => {
    let renders = 0;
    function Worktrees() {
      useProjectWorktrees("/repo-renders");
      renders += 1;
      return null;
    }
    mocks.listWorktrees.mockResolvedValue(list(false));
    await mount(createElement(Worktrees));
    const afterFirstLoad = renders;

    await gitChanged();
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(renders).toBe(afterFirstLoad);

    mocks.listWorktrees.mockResolvedValue(list(true));
    await gitChanged();
    expect(renders).toBe(afterFirstLoad + 1);
  });

  it("clears an old error even when the list is unchanged", async () => {
    let seen: { data?: unknown; error?: string } = {};
    function Worktrees() {
      seen = useProjectWorktrees("/repo-error");
      return null;
    }
    mocks.listWorktrees.mockResolvedValueOnce(list(false));
    await mount(createElement(Worktrees));

    mocks.listWorktrees.mockRejectedValueOnce(new Error("git busy"));
    await gitChanged();
    expect(seen.error).toContain("git busy");

    mocks.listWorktrees.mockResolvedValueOnce(list(false));
    await gitChanged();
    expect(seen.error).toBeUndefined();
    expect(seen.data).toEqual(list(false));
  });
});

describe("useAutoWorktree", () => {
  const onChange = vi.fn();
  const dirty = { worktrees: [{ path: "/repo", dirty: true }] };

  function Draft({ sessionId = "first" }: { sessionId?: string }) {
    useAutoWorktree({
      sessionId,
      cwd: "/repo",
      draft: true,
      mode: undefined,
      branch: undefined,
      onChange,
    });
    return null;
  }

  function pendingCheck() {
    let resolve!: (value: unknown) => void;
    let reject!: (error: Error) => void;
    const promise = new Promise((yes, no) => {
      resolve = yes;
      reject = no;
    });
    mocks.listWorktrees.mockReturnValueOnce(promise);
    return { resolve, reject };
  }

  async function start() {
    onChange.mockClear();
    mocks.gitBranches.mockResolvedValue(branches("main"));
    mocks.listWorktrees.mockResolvedValue({ worktrees: [] });
    const first = pendingCheck();
    await mount(createElement(Draft));
    return first;
  }

  it("runs one follow-up for five changes and lets it decide", async () => {
    const first = await start();
    const second = pendingCheck();
    for (let i = 0; i < 5; i++) await gitChanged();
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(dirty));
    expect(onChange).not.toHaveBeenCalled();
    await act(async () => second.resolve(dirty));
    expect(onChange).toHaveBeenCalledWith("worktree", "main");
    expect(mocks.listWorktrees.mock.calls).toEqual([
      ["/repo", "own"],
      ["/repo", "own"],
    ]);
  });

  it("ignores a dirty answer that a commit made out of date", async () => {
    const first = await start();
    await gitChanged();
    await act(async () => first.resolve(dirty));
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("uses the owning checkout even when Git resolved a symlink", async () => {
    const first = await start();
    const real = { worktrees: [{ path: "/real/repo", dirty: true }] };
    await act(async () => first.resolve(real));
    expect(onChange).toHaveBeenCalledWith("worktree", "main");
  });

  it("runs the queued check even if the first check fails", async () => {
    const first = await start();
    mocks.listWorktrees.mockResolvedValue(dirty);
    await gitChanged();
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(1);
    await act(async () => first.reject(new Error("git busy")));
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledWith("worktree", "main");
  });

  it("drops a queued check and its result on unmount", async () => {
    const first = await start();
    await gitChanged();
    await act(async () => root?.unmount());
    root = undefined;
    await act(async () => first.resolve(dirty));
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(1);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("checks a new draft afresh after the old request finishes", async () => {
    const first = await start();
    await gitChanged();
    await act(async () =>
      root?.render(createElement(Draft, { sessionId: "next" })),
    );
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(1);
    await act(async () => first.resolve(dirty));
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("does not carry a dirty result into another draft in the same folder", async () => {
    const first = await start();
    await act(async () => first.resolve(dirty));
    await act(async () =>
      root?.render(createElement(Draft, { sessionId: "next" })),
    );
    expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
    expect(onChange).toHaveBeenCalledTimes(1);
  });
});

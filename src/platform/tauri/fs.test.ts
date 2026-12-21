import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-dialog";
import {
  gitBranches,
  gitCommit,
  gitDiffIndex,
  gitDiffStats,
  gitDiffFiles,
  notifyGitChanged,
  type GitDiffIndex,
  gitHeadMessage,
  gitLocateFiles,
  isCheckoutBlockedByChanges,
  listSkills,
  pickFolders,
  resolveProjectLocation,
  sameGitCheckout,
  subscribeGitChanged,
} from "./fs";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

vi.mock("@tauri-apps/plugin-dialog", () => ({
  open: vi.fn(),
}));

describe("pickFolders", () => {
  it("returns every folder chosen in one pass", async () => {
    vi.mocked(open).mockResolvedValueOnce(["/a/one", "/a/two"]);
    await expect(pickFolders()).resolves.toEqual(["/a/one", "/a/two"]);
    expect(vi.mocked(open).mock.calls[0]?.[0]).toMatchObject({
      directory: true,
      multiple: true,
    });
  });

  it("handles the dialog returning a bare string for a single folder", async () => {
    vi.mocked(open).mockResolvedValueOnce("/a/only");
    await expect(pickFolders()).resolves.toEqual(["/a/only"]);
  });

  it("returns nothing when the dialog is dismissed", async () => {
    vi.mocked(open).mockResolvedValueOnce(null);
    await expect(pickFolders()).resolves.toEqual([]);
  });
});

describe("isCheckoutBlockedByChanges", () => {
  it("detects git's tracked-file checkout error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "error: Your local changes to the following files would be overwritten by checkout:\n\ta.txt\nPlease commit your changes or stash them before you switch branches.",
      ),
    ).toBe(true);
  });

  it("detects git's untracked-file checkout error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "error: The following untracked working tree files would be overwritten by checkout:\n\tnew.txt\nPlease move or remove them before you switch branches.",
      ),
    ).toBe(true);
  });

  it("detects the mapped app error", () => {
    expect(
      isCheckoutBlockedByChanges(
        "Your local changes would be overwritten. Commit or stash them first.",
      ),
    ).toBe(true);
  });

  it("ignores unrelated git errors", () => {
    expect(isCheckoutBlockedByChanges("Branch missing not found")).toBe(false);
    expect(isCheckoutBlockedByChanges("Not a git repository")).toBe(false);
  });
});

describe("listSkills", () => {
  it("invokes list_skills with cwd and disabledPaths", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listSkills("/repo", ["/repo/.agents/skills/review/SKILL.md"]);
    expect(invoke).toHaveBeenCalledWith("list_skills", {
      cwd: "/repo",
      disabledPaths: ["/repo/.agents/skills/review/SKILL.md"],
    });
  });

  it("passes null when disabledPaths is omitted", async () => {
    vi.mocked(invoke).mockResolvedValueOnce([]);
    await listSkills("/repo");
    expect(invoke).toHaveBeenCalledWith("list_skills", {
      cwd: "/repo",
      disabledPaths: null,
    });
  });
});

describe("resolveProjectLocation", () => {
  it("passes the saved filesystem identity to the backend", async () => {
    vi.mocked(invoke).mockResolvedValueOnce({
      path: "/repo-renamed",
      identity: "unix:1:2",
    });

    await expect(resolveProjectLocation("/repo", "unix:1:2")).resolves.toEqual({
      path: "/repo-renamed",
      identity: "unix:1:2",
    });
    expect(invoke).toHaveBeenCalledWith("resolve_project_location", {
      path: "/repo",
      identity: "unix:1:2",
    });
  });

  it("uses null until the project has a saved identity", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(null);
    await resolveProjectLocation("/repo");
    expect(invoke).toHaveBeenCalledWith("resolve_project_location", {
      path: "/repo",
      identity: null,
    });
  });
});

describe("gitCommit", () => {
  it("invokes git_commit without amend by default", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await gitCommit("/repo", "Add feature");
    expect(invoke).toHaveBeenCalledWith("git_commit", {
      cwd: "/repo",
      message: "Add feature",
      amend: false,
    });
  });

  it("passes amend when requested", async () => {
    vi.mocked(invoke).mockResolvedValueOnce(undefined);
    await gitCommit("/repo", "Fix feature", true);
    expect(invoke).toHaveBeenCalledWith("git_commit", {
      cwd: "/repo",
      message: "Fix feature",
      amend: true,
    });
  });
});

describe("gitHeadMessage", () => {
  it("invokes git_head_message with cwd", async () => {
    vi.mocked(invoke).mockResolvedValueOnce("Subject\n\nBody");
    await expect(gitHeadMessage("/repo")).resolves.toBe("Subject\n\nBody");
    expect(invoke).toHaveBeenCalledWith("git_head_message", { cwd: "/repo" });
  });
});

describe("agent Git changes", () => {
  beforeEach(() => {
    vi.stubGlobal("window", new EventTarget());
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("coalesces ten calls and waits 400 ms from the last call independently per folder", () => {
    const a = vi.fn();
    const b = vi.fn();
    subscribeGitChanged(a, "/a");
    subscribeGitChanged(b, "/b");
    notifyGitChanged({ cwd: "/b" });
    for (let i = 0; i < 10; i++) {
      notifyGitChanged({ cwd: i % 2 ? "/a/" : "/a" });
      vi.advanceTimersByTime(100);
    }
    expect(b).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(299);
    expect(a).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(a).toHaveBeenCalledTimes(1);
  });

  it("refreshes at 2 seconds even when tools keep finishing", () => {
    const refresh = vi.fn();
    subscribeGitChanged(refresh, "/a");
    for (let i = 0; i < 8; i++) {
      notifyGitChanged({ cwd: "/a" });
      vi.advanceTimersByTime(249);
    }
    expect(refresh).not.toHaveBeenCalled();
    vi.advanceTimersByTime(8);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("matches parent and child folders and immediately broadcasts a user change", () => {
    const parent = vi.fn();
    const child = vi.fn();
    const other = vi.fn();
    subscribeGitChanged(parent, "C:\\Repo");
    subscribeGitChanged(child, "c:/repo/sub/src");
    subscribeGitChanged(other, "c:/repo/sub-other");
    notifyGitChanged({ cwd: "C:/repo/sub/" });
    vi.advanceTimersByTime(400);
    expect(parent).toHaveBeenCalledTimes(1);
    expect(child).toHaveBeenCalledTimes(1);
    expect(other).not.toHaveBeenCalled();
    notifyGitChanged({ cwd: "c:/repo/sub" });
    notifyGitChanged();
    expect(parent).toHaveBeenCalledTimes(2);
    expect(child).toHaveBeenCalledTimes(2);
    expect(other).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(400);
    expect(parent).toHaveBeenCalledTimes(2);
  });

  it("normalizes Windows paths within a remote host and coalesces their changes", () => {
    const cwd = "remote://host/C:/Repo";
    expect(sameGitCheckout(cwd, "remote://host/c:/repo")).toBe(true);
    expect(sameGitCheckout(cwd, "remote://host/c:/repo/src")).toBe(true);
    expect(sameGitCheckout(cwd, "remote://other/c:/repo")).toBe(false);
    expect(sameGitCheckout(cwd, "C:/Repo")).toBe(false);
    expect(sameGitCheckout("remote://host/home/Repo", "remote://host/home/repo")).toBe(false);
    expect(sameGitCheckout("remote://host//Server/Share", "remote://host//server/share")).toBe(true);

    const refresh = vi.fn();
    subscribeGitChanged(refresh, cwd);
    notifyGitChanged({ cwd });
    notifyGitChanged({ cwd: "remote://host/c:/repo/" });
    vi.advanceTimersByTime(400);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("retries a stale read before dispatch and keeps the new read at dispatch", async () => {
    const refresh = vi.fn();
    subscribeGitChanged(refresh, "/early");
    vi.mocked(invoke).mockReset()
      .mockResolvedValueOnce({ head: "old" })
      .mockResolvedValueOnce({ head: "new" })
      .mockResolvedValue({ head: "later" });
    const before = gitDiffIndex("/early");
    notifyGitChanged({ cwd: "/early/src" });
    await expect(before).resolves.toEqual({ head: "new" });
    expect(refresh).not.toHaveBeenCalled();

    const after = gitDiffIndex("/early");
    vi.advanceTimersByTime(400);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(gitDiffIndex("/early")).toBe(after);
    await after;
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("replaces a branch list that was in flight when the user switched branches", async () => {
    vi.mocked(invoke).mockReset()
      .mockResolvedValueOnce({ current: "old" })
      .mockResolvedValueOnce({ current: "new" });
    const branches = gitBranches("/repo");
    notifyGitChanged();
    await expect(branches).resolves.toEqual({ current: "new" });
  });

  it("invalidates a sibling's pending branches using an already located file", async () => {
    vi.mocked(invoke).mockReset()
      .mockResolvedValueOnce([{ root: "/located", relative: "src/file.ts" }])
      .mockResolvedValueOnce({ current: "old" })
      .mockResolvedValue({ current: "new" });
    await gitLocateFiles(["/located/src/file.ts"]);
    const branches = gitBranches("/located/tests");
    notifyGitChanged({ cwd: "/located/src" });
    await expect(branches).resolves.toEqual({ current: "new" });
    vi.advanceTimersByTime(400);
    expect(invoke).toHaveBeenCalledTimes(3);
  });

  it("keeps exact index paths while invalidating every spelling of one folder", async () => {
    vi.mocked(invoke).mockReset().mockImplementation(async (_command, args) => ({
      files: [{ path: `${(args as { cwd: string }).cwd}/file.ts` }],
    }));
    const upper = gitDiffIndex("C:/Repo");
    const lower = gitDiffIndex("c:/repo");
    expect(gitDiffIndex("c:/repo")).toBe(lower);
    notifyGitChanged({ cwd: "C:\\REPO" });
    const [first, second] = await Promise.all([upper, lower]);
    expect(first.files[0].path).toBe("C:/Repo/file.ts");
    expect(second.files[0].path).toBe("c:/repo/file.ts");
    vi.advanceTimersByTime(400);
    expect(invoke).toHaveBeenCalledTimes(4);
  });

  it("drops file lists for all cwd spellings when publishing an index", async () => {
    vi.mocked(invoke).mockReset().mockResolvedValue({ files: [] });
    const upper = gitDiffFiles("D:/Repo");
    const lower = gitDiffFiles("d:/repo");
    const index = gitDiffIndex("D:/Repo");
    notifyGitChanged({ cwd: "d:/repo", invalidatePending: false });
    expect(gitDiffIndex("D:/Repo")).toBe(index);
    await Promise.all([upper, lower, index]);
    expect(invoke).toHaveBeenCalledTimes(5);
  });

  it("keeps a published index but retries older reads for a nested folder", async () => {
    vi.mocked(invoke).mockReset().mockResolvedValue({ files: [] });
    const root = gitDiffIndex("/project");
    const child = gitDiffIndex("/project/src");
    notifyGitChanged({ cwd: "/project/", invalidatePending: false });
    expect(gitDiffIndex("/project")).toBe(root);
    await Promise.all([root, child]);
    expect(invoke).toHaveBeenCalledTimes(3);
    expect(invoke).toHaveBeenLastCalledWith("git_diff_index", { cwd: "/project/src" });
  });

  it("does not reuse an older file list when the panel publishes an index", async () => {
    vi.mocked(invoke).mockReset()
      .mockResolvedValueOnce({ files: ["old"] })
      .mockResolvedValue({ files: ["fresh"] });
    const first = gitDiffFiles("/working-tree");
    notifyGitChanged({ cwd: "/working-tree", invalidatePending: false });
    const refresh = gitDiffFiles("/working-tree");
    await expect(refresh).resolves.toEqual({ files: ["fresh"] });
    await expect(first).resolves.toEqual({ files: ["fresh"] });
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("retries only the affected in-flight reads and preserves B's pending promise", async () => {
    vi.mocked(invoke).mockReset().mockResolvedValue({ files: ["new"] });
    const a = gitDiffIndex("/a");
    const b = gitDiffIndex("/b");
    notifyGitChanged({ cwd: "/a/src" });
    vi.advanceTimersByTime(400);
    expect(gitDiffIndex("/b")).toBe(b);
    const fresh = gitDiffIndex("/a");
    expect(fresh).not.toBe(a);
    await Promise.all([a, b, fresh]);
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});

describe("concurrent Git index reads", () => {
  it("shares one request per checkout and releases it after completion", async () => {
    vi.mocked(invoke).mockReset();
    let finish!: (value: GitDiffIndex) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const first = gitDiffIndex("/coalesced");
    const second = gitDiffIndex("/coalesced");
    expect(second).toBe(first);
    expect(invoke).toHaveBeenCalledTimes(1);
    const result = { files: [] } as unknown as GitDiffIndex;
    finish(result);
    await expect(second).resolves.toBe(result);
    vi.mocked(invoke).mockResolvedValueOnce(result);
    expect(gitDiffIndex("/coalesced")).not.toBe(first);
    await gitDiffIndex("/coalesced");
    expect(invoke).toHaveBeenCalledTimes(2);
  });

  it("does not mix worktrees and allows retries after failure", async () => {
    vi.mocked(invoke).mockReset();
    vi.mocked(invoke).mockRejectedValueOnce(new Error("Disk unavailable"));
    await expect(gitDiffIndex("/failed-index")).rejects.toThrow(
      "Disk unavailable",
    );
    vi.mocked(invoke).mockResolvedValue({ files: [] });
    const a = gitDiffIndex("/failed-index");
    const b = gitDiffIndex("/another-index");
    expect(a).not.toBe(b);
    await Promise.all([a, b]);
    expect(invoke).toHaveBeenCalledTimes(3);
  });
});

it("refreshes pre-mutation indexes for both original and new readers", async () => {
  vi.mocked(invoke).mockReset();
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  try {
    let finish!: (index: unknown) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const old = gitDiffIndex("/mutating");
    notifyGitChanged();
    vi.mocked(invoke).mockResolvedValue({ files: ["new"] });
    const fresh = gitDiffIndex("/mutating");
    expect(fresh).not.toBe(old);
    finish({ files: ["old"] });
    await expect(fresh).resolves.toEqual({ files: ["new"] });
    await expect(old).resolves.toEqual({ files: ["new"] });
  } finally {
    vi.unstubAllGlobals();
  }
});

it("coalesces stats and file reads separately without mixing checkouts", async () => {
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockResolvedValue({ files: [] });
  const stats = gitDiffStats("/stats-a");
  const files = gitDiffFiles("/stats-a");
  expect(gitDiffStats("/stats-a")).toBe(stats);
  expect(gitDiffFiles("/stats-a")).toBe(files);
  expect(stats).not.toBe(files);
  const other = gitDiffStats("/stats-b");
  expect(other).not.toBe(stats);
  await Promise.all([stats, files, other]);
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("does not publish a stale failure after a mutation", async () => {
  vi.mocked(invoke).mockReset();
  vi.stubGlobal("window", { dispatchEvent: vi.fn() });
  try {
    let fail!: (error: Error) => void;
    vi.mocked(invoke).mockImplementationOnce(
      () =>
        new Promise((_, reject) => {
          fail = reject;
        }),
    );
    const old = gitDiffStats("/failed-mutation");
    notifyGitChanged();
    vi.mocked(invoke).mockResolvedValue({
      files: 1,
      additions: 2,
      deletions: 3,
    });
    fail(new Error("old checkout unavailable"));
    await expect(old).resolves.toEqual({
      files: 1,
      additions: 2,
      deletions: 3,
    });
  } finally {
    vi.unstubAllGlobals();
  }
});

describe("versioned files", () => {
  it("textVersion matches known SHA-256 vectors", async () => {
    const { textVersion } = await import("./fs");
    expect(await textVersion("")).toBe("e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
    expect(await textVersion("abc")).toBe("ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
  });
  it("maps CONFLICT strings to DiskConflictError", async () => {
    const { writeTextFileChecked, DiskConflictError } = await import("./fs");
    vi.mocked(invoke).mockRejectedValueOnce("CONFLICT:deleted");
    const err = await writeTextFileChecked("/a", "x", "v").catch((e) => e);
    expect(err).toBeInstanceOf(DiskConflictError);
    expect(err.kind).toBe("deleted");
    vi.mocked(invoke).mockRejectedValueOnce(new Error("CONFLICT:changed"));
    const err2 = await writeTextFileChecked("/a", "x", "v").catch((e) => e);
    expect(err2.kind).toBe("changed");
  });
  it("isMissingFileError", async () => {
    const { isMissingFileError } = await import("./fs");
    expect(isMissingFileError("No such file or directory (os error 2)")).toBe(true);
    expect(isMissingFileError(new Error("ENOENT"))).toBe(true);
    expect(isMissingFileError("denied")).toBe(false);
  });
});

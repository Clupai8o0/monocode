import { beforeEach, describe, expect, it, vi } from "vitest";

const invokeWorkspace = vi.fn();

vi.mock("../../../platform/tauri/fs", () => ({
  invokeWorkspace: (...args: unknown[]) => invokeWorkspace(...args),
  notifyGitChanged: vi.fn(),
  resolveProjectLocation: vi.fn(),
}));

const { mergeTargetFor } = await import("./worktrees");

describe("mergeTargetFor", () => {
  beforeEach(() => {
    invokeWorkspace.mockReset();
  });

  it("lists worktrees without per-worktree git status (first send must not scan every checkout)", async () => {
    invokeWorkspace.mockResolvedValue({
      defaultRoot: "/repo-worktrees",
      worktrees: [
        { path: "/repo", branch: "main", isMain: true },
        { path: "/repo-worktrees/a", branch: "feat/a", isMain: false },
      ],
    });
    await expect(mergeTargetFor("/repo-worktrees/a", undefined)).resolves.toBe("feat/a");
    expect(invokeWorkspace).toHaveBeenCalledWith("git_worktrees", {
      cwd: "/repo-worktrees/a",
      light: true,
    });
  });

  it("needs no listing for a named local base", async () => {
    await expect(mergeTargetFor("/repo", "develop")).resolves.toBe("develop");
    expect(invokeWorkspace).not.toHaveBeenCalled();
  });
});

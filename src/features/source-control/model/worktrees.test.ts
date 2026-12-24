// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  gitLocateFiles,
  notifyGitChanged,
  sameGitCheckout,
  subscribeGitChanged,
} from "../../../platform/tauri/fs";
import { forgetProject, rememberProject, savePinnedProjects } from "../../projects/model/recents";
import { newFileTab, newTerminalFile } from "../../workspace/model/layout";
import { newSession, sessionWorkCwd } from "../../sessions/model/session";
import {
  sessionInWorktree,
  detachSessionWorktree,
  assertWorktreeFilesClosed,
  bringBackWorktree,
  listWorktrees,
  removeWorktree,
  worktreeDeletedExternally,
  worktreeSessionIds,
  type Worktree,
} from "./worktrees";

const dirs = vi.hoisted(() => new Set<string>());
vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async (_command: string, args: { path: string }) =>
    dirs.has(args.path) ? { path: args.path, identity: "dir" } : null,
  ),
}));

it("only sends a worktree status mode when requested", async () => {
  await listWorktrees("/repo");
  await listWorktrees("/repo", "own");
  await listWorktrees("/repo", "all");
  expect(vi.mocked(invoke).mock.calls).toStrictEqual([
    ["git_worktrees", { cwd: "/repo" }],
    ["git_worktrees", { cwd: "/repo", status: "own" }],
    ["git_worktrees", { cwd: "/repo", status: "all" }],
  ]);
});

const tree: Worktree = {
  path: "/repo-worktrees/feature",
  branch: "feature",
  head: "abc",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
};

it("refreshes siblings in a listed checkout without crossing into a nested worktree", async () => {
  vi.mocked(invoke).mockClear().mockResolvedValueOnce({
    worktrees: [
      { ...tree, path: "/repo", isMain: true },
      { ...tree, path: "/repo/linked" },
    ],
  });
  await listWorktrees("/repo/src");
  const sibling = vi.fn();
  const nested = vi.fn();
  const stopSibling = subscribeGitChanged(sibling, "/repo/tests");
  const stopNested = subscribeGitChanged(nested, "/repo/linked/src");
  vi.useFakeTimers();
  try {
    notifyGitChanged({ cwd: "/repo/src" });
    vi.advanceTimersByTime(400);
    expect(sibling).toHaveBeenCalledTimes(1);
    expect(nested).not.toHaveBeenCalled();
    expect(sameGitCheckout("/repo/linked/src", "/repo/linked/tests")).toBe(true);
    expect(sameGitCheckout("/repo", "/repo/linked")).toBe(false);
    expect(invoke).toHaveBeenCalledTimes(1);
  } finally {
    stopSibling();
    stopNested();
    vi.useRealTimers();
  }
});

it("only groups unknown siblings under a registered project folder", () => {
  const siblings = () => sameGitCheckout("/app/src", "/app/tests");
  expect(siblings()).toBe(false);
  rememberProject("/app");
  try {
    expect(siblings()).toBe(true);
    expect(sameGitCheckout("/app/src", "/app-other/tests")).toBe(false);
  } finally {
    forgetProject("/app");
  }
  expect(siblings()).toBe(false);
});

it("uses a pinned parent when only the listener's checkout is known", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    worktrees: [{ ...tree, path: "/pinned/tests", isMain: true }],
  });
  await listWorktrees("/pinned/tests");
  savePinnedProjects(["/pinned"]);
  try {
    expect(sameGitCheckout("/pinned/tests", "/pinned/src")).toBe(true);
    expect(sameGitCheckout("/pinned/src", "/pinned/tests")).toBe(false);
  } finally {
    savePinnedProjects([]);
  }
});

it("ignores removed checkouts in pending results but still learns unrelated roots", async () => {
  const main = { ...tree, path: "/slow", isMain: true };
  const nested = { ...tree, path: "/slow/nested" };
  const listing = { worktrees: [main, nested] };
  let finish!: () => void;
  const wait = new Promise<void>((resolve) => {
    finish = resolve;
  });
  vi.mocked(invoke)
    .mockResolvedValueOnce(listing)
    .mockImplementationOnce(() => wait.then(() => listing))
    .mockImplementationOnce(() => wait.then(() => ({
      worktrees: [{ ...main, path: "/unrelated" }],
    })))
    .mockImplementationOnce(() => wait.then(() => [
      { root: nested.path, relative: "old.ts" },
      { root: "/other", relative: "file.ts" },
    ]))
    .mockResolvedValueOnce({ projectCwd: main.path, sessionIds: [] });
  await listWorktrees(main.path);
  expect(sameGitCheckout(main.path, nested.path)).toBe(false);
  const slow = listWorktrees(main.path);
  const unrelated = listWorktrees("/unrelated/src");
  const files = gitLocateFiles([`${nested.path}/old.ts`, "/other/file.ts"]);
  await removeWorktree(main.path, nested.path, false);
  finish();
  await Promise.all([slow, unrelated, files]);
  expect(sameGitCheckout(main.path, nested.path)).toBe(true);
  expect(sameGitCheckout("/unrelated/src", "/unrelated/tests")).toBe(true);
  expect(sameGitCheckout("/other/src", "/other/tests")).toBe(true);
});

describe("worktree deletion preflight", () => {
  it("blocks open files and terminals, including nested working folders", () => {
    for (const file of [
      newFileTab(`${tree.path}/file.ts`, tree.path),
      newFileTab(`${tree.path}/file.ts`, "/repo"),
      newTerminalFile(tree.path),
      newTerminalFile(`${tree.path}/src`),
    ]) {
      expect(() => assertWorktreeFilesClosed(tree.path, [file])).toThrow(
        "Close the files and terminals",
      );
    }
  });

  it("allows unrelated files and similarly named sibling worktrees", () => {
    expect(() =>
      assertWorktreeFilesClosed(tree.path, [
        newFileTab("/repo/file.ts", "/repo"),
        newTerminalFile(`${tree.path}-other`),
      ]),
    ).not.toThrow();
  });
});

describe("working-copy context", () => {
  it("lets an empty session select a worktree and return to main in place", () => {
    const session = {
      ...newSession("codex", "/repo"),
      providerSessionId: "old-provider",
      context: { used: 12 },
      composerSeed: "An unsent draft",
      blocks: [{ id: "s", role: "status" as const, text: "Ready" }],
    };
    const selected = sessionInWorktree(session, tree);
    expect(selected.cwd).toBe("/repo");
    expect(selected.id).toBe(session.id);
    expect(selected.blocks).toBe(session.blocks);
    expect(selected.composerSeed).toBe("An unsent draft");
    expect(sessionWorkCwd(selected)).toBe(tree.path);
    expect(selected.providerSessionId).toBeUndefined();
    expect(selected.context).toBeUndefined();
    const main = sessionInWorktree(selected, {
      ...tree,
      path: "/repo",
      branch: "main",
      isMain: true,
    });
    expect(main.worktreeCwd).toBeUndefined();
    expect(main.id).toBe(session.id);
    expect(sessionWorkCwd(main)).toBe("/repo");
  });

  it("starts a separate session on main without changing the worktree conversation", () => {
    const source = {
      ...newSession("codex", "/repo"),
      worktreeCwd: tree.path,
      branch: tree.branch!,
      providerSessionId: "existing-agent-thread",
      providerAccountId: "work-account",
      context: { used: 12 },
      title: "Build feature",
      blocks: [{ id: "u", role: "user" as const, text: "Build feature" }],
      composerSeed: "Keep this draft here",
    };
    const before = structuredClone(source);
    const selected = sessionInWorktree(source, {
      ...tree,
      path: "/repo",
      branch: "main",
      isMain: true,
    });
    expect(source).toEqual(before);
    expect(selected.id).not.toBe(source.id);
    expect(selected.cwd).toBe(source.cwd);
    expect(selected.worktreeCwd).toBeUndefined();
    expect(sessionWorkCwd(selected)).toBe("/repo");
    expect(selected.branch).toBe("main");
    expect(selected.blocks).toEqual([]);
    expect(selected.providerSessionId).toBeUndefined();
    expect(selected.context).toBeUndefined();
    expect(selected.composerSeed).toBeUndefined();
    expect(selected.title).not.toBe(source.title);
    expect(selected.harness).toBe(source.harness);
    expect(selected.model).toBe(source.model);
    expect(selected.modelSettings).toEqual(source.modelSettings);
    expect(selected.runtimeMode).toBe(source.runtimeMode);
    expect(selected.providerAccountId).toBe(source.providerAccountId);
  });

  it("binds a session after the first user message even without a provider thread", () => {
    const source = {
      ...newSession("codex", "/repo"),
      // Attachment-only messages count too.
      blocks: [{ id: "u", role: "user" as const, text: "" }],
    };
    const selected = sessionInWorktree(source, tree);
    expect(selected.id).not.toBe(source.id);
    expect(selected.blocks).toEqual([]);
    expect(sessionWorkCwd(selected)).toBe(tree.path);
    expect(sessionWorkCwd(source)).toBe("/repo");
    expect(source.blocks).toHaveLength(1);
  });

  it("opens a new session when selecting another linked worktree", () => {
    const source = {
      ...newSession("codex", "/repo"),
      worktreeCwd: tree.path,
      blocks: [{ id: "u", role: "user" as const, text: "Build feature" }],
    };
    const other = { ...tree, path: "/repo-worktrees/other", branch: "other" };
    const selected = sessionInWorktree(source, other);
    expect(selected.id).not.toBe(source.id);
    expect(selected.cwd).toBe("/repo");
    expect(selected.worktreeCwd).toBe(other.path);
    expect(source.worktreeCwd).toBe(tree.path);
  });

  it("leaves the current working copy and provider context unchanged when reselected", () => {
    const source = {
      ...newSession("codex", "/repo"),
      worktreeCwd: tree.path,
      providerSessionId: "existing-agent-thread",
      context: { used: 12 },
      blocks: [{ id: "u", role: "user" as const, text: "Build feature" }],
    };
    expect(sessionInWorktree(source, tree)).toBe(source);
  });

  it("counts shared, archived, and unsaved sessions without double counting", () => {
    const saved = { ...tree, sessionIds: ["saved", "archived", "moved"] };
    const sessions = [
      { ...newSession("codex", "/repo"), id: "saved", worktreeCwd: tree.path },
      { ...newSession("codex", "/repo"), id: "blank", worktreeCwd: tree.path },
      { ...newSession("codex", "/repo"), id: "moved" },
      { ...newSession("codex", tree.path), id: "opened-as-project" },
    ];
    expect(worktreeSessionIds(saved, sessions).sort()).toEqual([
      "archived",
      "blank",
      "opened-as-project",
      "saved",
    ]);
  });
});

describe("sessions kept after worktree deletion", () => {
  const source = {
    ...newSession("codex", "/repo"),
    worktreeCwd: tree.path,
    branch: "feature",
    providerSessionId: "old-agent-thread",
    title: "Build feature",
    blocks: [{ id: "u", role: "user" as const, text: "Build feature" }],
  };

  it("keeps the transcript and clears the selected branch and provider", () => {
    const kept = detachSessionWorktree(source, "/repo", tree.path);
    expect(kept.id).toBe(source.id);
    expect(kept.blocks).toBe(source.blocks);
    expect(kept.title).toBe(source.title);
    expect(kept.worktreeRemoved).toBe(true);
    expect(kept.branch).toBeUndefined();
    expect(kept.providerSessionId).toBeUndefined();
    expect(
      worktreeSessionIds({ ...tree, sessionIds: [source.id] }, [kept]),
    ).toEqual([]);
  });

  it("moves a directly opened worktree's project identity to the surviving repository", () => {
    const direct = {
      ...source,
      cwd: `${tree.path}/src`,
      worktreeCwd: undefined,
    };
    const kept = detachSessionWorktree(direct, "/repo", tree.path);
    expect(kept.cwd).toBe("/repo");
    expect(kept.worktreeCwd).toBe(`${tree.path}/src`);
  });

  it.each(["/repo", tree.path, "/repo-worktrees/other"])(
    "continues the same conversation in %s",
    (path) => {
      const kept = detachSessionWorktree(source, "/repo", tree.path);
      const selected = sessionInWorktree(kept, { ...tree, path });
      expect(selected.id).toBe(source.id);
      expect(selected.title).toBe(source.title);
      expect(selected.blocks[0]).toEqual(source.blocks[0]);
      expect(selected.blocks.at(-1)?.handoff?.pending).toBe(true);
      expect(selected.blocks.at(-1)?.text).toContain("Build feature");
      expect(sessionWorkCwd(selected)).toBe(path);
      expect(selected.worktreeRemoved).toBeUndefined();
      expect(selected.providerSessionId).toBeUndefined();
    },
  );
});

describe("worktrees removed outside the app", () => {
  it("detects a deleted worktree only while its parent folder remains", async () => {
    dirs.clear();
    dirs.add("/repo-worktrees");
    dirs.add(tree.path);
    expect(await worktreeDeletedExternally(tree.path)).toBe(false);
    dirs.delete(tree.path);
    expect(await worktreeDeletedExternally(tree.path)).toBe(true);
    // An unmounted volume takes the parent with it; keep the session bound.
    dirs.delete("/repo-worktrees");
    expect(await worktreeDeletedExternally(tree.path)).toBe(false);
  });

  describe("bringing a deleted worktree back", () => {
    const chat = { id: "a", cwd: "/repo", worktreeCwd: tree.path, branch: "feature" };
    const other = { ...chat, id: "b" };
    let known: Worktree[];
    let steps: string[];
    const stop = async () => void steps.push("stop");
    beforeEach(() => {
      known = [];
      steps = [];
      dirs.clear();
      dirs.add("/repo-worktrees");
      vi.mocked(invoke).mockImplementation(async (command, args) => {
        if (command === "git_worktrees") return { worktrees: known, defaultRoot: "" };
        if (command === "git_worktree_restore") {
          const { path, branch } = args as { path: string; branch: string };
          expect(args).toEqual({ cwd: "/repo", path: tree.path, branch, sessionIds: [] });
          steps.push(`restore ${branch}`);
          dirs.add(path);
          return tree;
        }
        const { path } = args as { path: string };
        return dirs.has(path) ? { path, identity: "dir" } : null;
      });
    });

    it("uses the chat's branch and restarts the agent", async () => {
      expect(await bringBackWorktree(chat, stop)).toBe("feature");
      expect(steps).toEqual(["restore feature", "stop"]);
      expect(await bringBackWorktree(chat, stop)).toBeNull();
      expect(steps).toHaveLength(2);
    });

    it("leaves other chats alone", async () => {
      expect(await bringBackWorktree({ ...chat, branch: undefined }, stop)).toBeNull();
      expect(await bringBackWorktree({ ...chat, worktreeRemoved: true }, stop)).toBeNull();
      expect(await bringBackWorktree({ ...chat, orchestrationLeadId: "lead" }, stop)).toBeNull();
      expect(await bringBackWorktree({ id: "a", cwd: "/repo", branch: "main" }, stop)).toBeNull();
      // An unmounted volume must not be filled in.
      dirs.clear();
      expect(await bringBackWorktree(chat, stop)).toBeNull();
      expect(steps).toEqual([]);
    });

    it("prefers the branch Git recorded for the folder", async () => {
      known = [{ ...tree, branch: "switched", prunable: true }];
      expect(await bringBackWorktree(chat, stop)).toBe("switched");
      dirs.delete(tree.path);
      known = [{ ...tree, branch: null, prunable: true }];
      expect(await bringBackWorktree(chat, stop)).toBeNull();
    });

    it("restores a shared folder once and restarts both agents", async () => {
      const both = [bringBackWorktree(chat, stop), bringBackWorktree(other, stop)];
      expect(await Promise.all(both)).toEqual(["feature", "feature"]);
      expect(steps).toEqual(["restore feature", "stop", "stop"]);
    });

    it("restarts another chat's agent when it writes later", async () => {
      expect(await bringBackWorktree(chat, stop)).toBe("feature");
      expect(await bringBackWorktree(other, stop)).toBeNull();
      expect(await bringBackWorktree(other, stop)).toBeNull();
      expect(steps).toEqual(["restore feature", "stop", "stop"]);
    });

    it("tries its own branch when the other chat has none", async () => {
      const both = [
        bringBackWorktree({ ...chat, branch: undefined }, stop),
        bringBackWorktree(other, stop),
      ];
      expect((await Promise.all(both))[1]).toBe("feature");
      expect(steps.filter((step) => step.startsWith("restore"))).toEqual(["restore feature"]);
    });
  });
});

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { newSession, sessionWorkCwd } from "../../sessions/model/session";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Worktree } from "../../source-control/model/worktrees";
import type { PaneTree } from "../../workspace/ui/PaneTree";
import { removeFolders } from "../model/folderCleanup";
import { newTab } from "../../workspace/model/layout";
import { archiveSelected } from "../model/archiveRefusals";
import type { TidyControl } from "./TidyControl";

let control: ComponentProps<typeof TidyControl>;
vi.mock("./TidyControl", () => ({
  TidyControl: (props: typeof control) => {
    control = props;
    return null;
  },
}));
let pane: ComponentProps<typeof PaneTree>;
vi.mock("../../workspace/ui/PaneTree", () => ({
  PaneTree: (props: typeof pane) => {
    pane = props;
    return null;
  },
}));
vi.mock("../../../platform/errors/report", async (original) => ({
  ...(await original<typeof import("../../../platform/errors/report")>()),
  report: vi.fn(),
}));

it("blocks file and working-copy opens during cleanup, then opens a restored chat in its subfolder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const active = newSession("codex", "/repo");
  const nested = { ...newSession("codex", active.cwd), worktreeCwd: "/tree/src", worktreeRemoved: true };
  const row = { ...newSession("codex", active.cwd), worktreeCwd: "/tree", branch: "mc/x", archived: true };
  const tree = { path: row.worktreeCwd, branch: row.branch, sessionIds: [row.id, nested.id] };
  let finish!: () => void;
  const started = new Promise<void>((resolve) => {
    mockIPC((cmd, args) => {
      if (cmd === "session_get") return (args as { sessionId: string }).sessionId === row.id ? row : nested;
      if (cmd === "resolve_project_location") return { path: row.worktreeCwd };
      if (cmd === "git_worktrees") return { worktrees: [tree] };
      if (cmd === "worktree_remove_if_safe") return new Promise((done) => {
        finish = () => done(tree);
        resolve();
      });
      if (cmd === "git_worktree_restore") {
        const restored = { ...tree, sessionIds: [nested.id] };
        expect(args).toEqual({ cwd: active.cwd, ...restored });
        nested.worktreeRemoved = false;
        return restored;
      }
      return new Promise(() => {});
    }, { shouldMockEvents: true });
  });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    const { default: App } = await import("../../../app/App");
    const tab = newTab(active.id);
    await act(async () => root.render(createElement(App, {
      resumed: { sessions: [active], tabs: [tab], activeTabId: tab.id, projectCwd: active.cwd },
    })));
    const pending = removeFolders([row as SessionSummary]);
    await started;
    await act(async () => {
      const open = pane.onOpenFile as (path: string, nav: undefined, opts: { exact: true }) => void;
      open("/tree/src/file.ts", undefined, { exact: true });
    });
    expect.soft(() => control.checkFolderUse("/tree")).not.toThrow();
    const target = { ...tree, path: nested.worktreeCwd } as Worktree;
    await expect.soft(pane.onWorktreeChange!(active.id, target)).rejects.toThrow("being deleted");
    finish();
    await pending;
    await act(async () => control.onOpenSession(nested.id));
    const reopened = pane.sessions.find((s) => s.id === nested.id)!;
    expect(reopened.worktreeRemoved).toBeFalsy();
    expect(sessionWorkCwd(reopened)).toBe("/tree/src");
    expect(localStorage.getItem("monocode.tidy.restore." + row.id)).not.toBeNull();
  } finally {
    finish?.();
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.replaceChildren();
    localStorage.clear();
    clearMocks();
    vi.unstubAllGlobals();
  }
}, 60_000);

it("asks only on Decide, fails closed on a lost status and never forces a discard", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const session = {
    ...newSession("codex", "/tmp/project"),
    branch: "mc/x", mergeTarget: "main", worktreeCwd: "/tmp/project-worktrees/x",
  };
  session.blocks.push({ id: "prompt", role: "user", text: "Hello" });
  let fail = false;
  let branchMissing = false;
  const mutations = vi.fn();
  mockIPC((command, args) => {
    if (command === "git_worktree_merge_status") {
      // The branch lets a chat whose folder was deleted still be checked.
      expect(args).toMatchObject({ branch: "mc/x" });
      if (fail) throw new Error("unavailable");
      return { branch: "mc/x", target: "main", ahead: branchMissing ? 0 : 1, dirty: false, branchMissing };
    }
    if (command === "git_worktree_remove" || command === "session_set_archived") {
      return mutations(command);
    }
    return new Promise(() => {});
  }, { shouldMockEvents: true });
  const root = createRoot(document.body.appendChild(document.createElement("div")));
  try {
    const { default: App } = await import("../../../app/App");
    const active = newSession("codex", session.cwd);
    const tabs = [newTab(active.id), newTab(session.id)];
    await act(async () => root.render(createElement(App, {
      resumed: { sessions: [active, session], tabs, activeTabId: tabs[0].id, projectCwd: session.cwd },
    })));
    const result = await archiveSelected([session.id], (id) =>
      control.onArchive(id, true, { quiet: true, saved: session }));
    expect(result.reasons[session.id]).toBe("Needs your answer: unmerged work on mc/x");
    expect(document.querySelector("[data-close-unmerged]")).toBeNull();

    branchMissing = true;
    const missing = await archiveSelected([session.id], (id) =>
      control.onArchive(id, true, { quiet: true, saved: session }));
    expect(missing.reasons[session.id]).toBe("Needs your answer: its folder and branch mc/x are gone");
    expect(mutations).not.toHaveBeenCalled();
    branchMissing = false;

    fail = true;
    const decide = { quiet: false as const, keepFolder: vi.fn() };
    await expect(control.onArchive(session.id, true, decide)).rejects.toThrow("Could not check for unmerged work: unavailable");
    fail = false;
    let decision!: Promise<boolean>;
    await act(async () => { decision = control.onArchive(session.id, true, decide); });
    const discard = document.querySelector<HTMLButtonElement>("[data-close-unmerged-discard]");
    expect(discard).not.toBeNull();
    await act(async () => {
      discard!.click();
      await expect(decision).rejects.toThrow("Tidy keeps unmerged work");
    });
    expect(mutations).not.toHaveBeenCalled();
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    document.body.replaceChildren();
    localStorage.clear();
    clearMocks();
    vi.unstubAllGlobals();
  }
}, 60_000);

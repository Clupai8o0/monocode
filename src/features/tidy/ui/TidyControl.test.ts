// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { TidyControl } from "./TidyControl";
import { readCleanupProject, resetCleanupRows } from "../model/cleanupRows";
import { setCloseState } from "../model/closeState";
import { NEEDS_ANSWER, noteArchiveRefusal } from "../model/archiveRefusals";
import { UNDO_MS } from "../model/folderCleanup";
import type { SessionSummary } from "../../sessions/data/sessionStore";

const runs: never[] = [];
let rows: SessionSummary[];
let root: Root;
const archive = vi.fn();
const open = vi.fn();
const checkFolderUse = vi.fn();

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({
  notifyGitChanged: vi.fn(),
  resolveProjectLocation: async (path: string) => ({ path }),
}));
vi.mock("../../orchestration/model/orchestration", () => ({
  orchestrator: { subscribe: () => vi.fn(), snapshot: () => runs },
}));
vi.mock("../../power/model/powerTimers", () => ({ powerTimer: () => vi.fn() }));
vi.mock("../../sessions/data/sessionStore", () => ({
  listSessionsByProject: async () => rows,
  peekSession: async (id: string) => ({ ...rows.find((r) => r.id === id), mergeTarget: "main" }),
}));
vi.mock("../../source-control/model/worktrees", () => ({
  listWorktrees: async () => ({
    worktrees: rows.map((row) => ({
      path: row.worktreeCwd, branch: row.branch,
      sessionIds: rows.filter((r) => r.worktreeCwd === row.worktreeCwd).map((r) => r.id),
    })),
  }),
}));

const row = (id: string, archived = false) => ({
  id, title: id, updatedAt: 1, cwd: "/project", archived,
  worktreeCwd: "/" + id, branch: "mc/" + id,
}) as SessionSummary;
const button = (selector: string) => document.querySelector<HTMLButtonElement>(selector)!;
const click = (selector: string) => act(async () => button(selector).click());
const advance = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); });
const removes = () => vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "worktree_remove_if_safe");

async function show() {
  await readCleanupProject("/project");
  for (const r of rows) setCloseState(r.id, r.updatedAt, { kind: "safe", detail: "" });
  await act(async () => root.render(createElement(TidyControl, {
    projectPaths: ["/project"], busySessionIds: new Set<string>(),
    needsSessionIds: new Set<string>(), openSessionIds: new Set<string>(),
    onArchive: archive, onOpenSession: open, checkFolderUse,
  })));
  expect(invoke).not.toHaveBeenCalled();
  await click("[data-tidy-button]");
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  root = createRoot(document.body.appendChild(document.createElement("div")));
  archive.mockImplementation(async (id, archived) => {
    rows = rows.map((r) => r.id === id ? { ...r, archived } : r);
    return true;
  });
  vi.mocked(invoke).mockImplementation(async (cmd, args: any) => {
    if (cmd === "worktree_sizes") {
      return args.paths.map((path: string) => ({ path, bytes: path === "/locked" ? 3e9 : 1.2e9, error: null }));
    }
    if (cmd === "worktree_removal_check") {
      return args.path === "/locked"
        ? { removable: false, reason: "locked" }
        : { removable: true, reason: null };
    }
    if (cmd === "worktree_remove_if_safe") {
      rows = rows.map((r) => r.worktreeCwd === args.path ? { ...r, worktreeRemoved: true } : r);
      return { projectCwd: args.cwd, sessionIds: [args.path.slice(1)] };
    }
    throw new Error("Unexpected command " + cmd);
  });
});

afterEach(() => {
  act(() => root.unmount());
  document.body.replaceChildren();
  resetCleanupRows();
  localStorage.clear();
  vi.useRealTimers();
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

it("opens before sizing, keeps Undo across panel close, and removes only after expiry", async () => {
  rows = [row("one")];
  await show();
  expect(button("[data-tidy-archive]").textContent).toBe("Archive 1");
  await advance(60);
  expect(button("[data-tidy-archive]").textContent).toBe("Archive 1 · frees 1.2 GB");
  await click("[data-tidy-archive]");
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await click("[data-tidy-button]");
  await click("[data-tidy-undo]");
  await advance(UNDO_MS + 1);
  expect(removes()).toHaveLength(0);
  expect(rows[0].archived).toBe(false);
  await click("[data-tidy-archive]");
  await advance(UNDO_MS - 1);
  expect(removes()).toHaveLength(0);
  await advance(1);
  expect(button("[data-tidy-undo]")).toBeNull();
  expect(removes()).toHaveLength(1);
});

it("only offers safe archived folders on Disk and never rearchives them", async () => {
  rows = [row("small", true), row("locked", true), row("live")];
  await show();
  await click("[data-tidy-filter=disk]");
  await advance(60);
  expect(button("[data-tidy-row]").dataset.tidyRow).toBe("locked");
  expect(button("[data-tidy-row=locked]").textContent).toContain("Kept: locked");
  expect(button("[data-tidy-row=locked] input").disabled).toBe(true);
  expect(button("[data-tidy-archive]").textContent).toBe("Remove 1 · frees 1.2 GB");
  await click("[data-tidy-archive]");
  await click("[data-tidy-undo]");
  await advance(UNDO_MS + 1);
  expect(removes()).toHaveLength(0);
  await click("[data-tidy-archive]");
  await advance(UNDO_MS + 1);
  expect(archive).not.toHaveBeenCalled();
  expect(removes()).toEqual([["worktree_remove_if_safe", {
    path: "/small", cwd: "/project", mergeTarget: "main", exceptSessionIds: [],
    branch: "mc/small", sessionIds: ["small"],
  }]]);
});

it("keeps the folder when an editor opens a file during Undo", async () => {
  rows = [row("small", true)];
  await show();
  await advance(60);
  await click("[data-tidy-archive]");
  checkFolderUse.mockImplementation(() => { throw new Error("open file"); });
  await advance(UNDO_MS + 1);
  expect(removes()).toHaveLength(0);
  expect(button("[data-tidy-kept]").textContent).toBe("Kept: open file");
  checkFolderUse.mockReset();
  await act(async () => { window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })); });
  await click("[data-tidy-button]");
  await advance(60);
  expect(button("[data-tidy-archive]").disabled).toBe(false);
});

it("a failed Undo never cleans up and does not block later batches", async () => {
  rows = [row("first"), row("second")];
  await show();
  await click("[data-tidy-row=second] input");
  await click("[data-tidy-archive]");
  archive.mockResolvedValueOnce(false);
  await click("[data-tidy-undo]");
  expect(button("[role=status]").textContent).toContain("Try Undo again");
  await click("[data-tidy-row=second] input");
  expect(button("[data-tidy-archive]").disabled).toBe(false);
  await click("[data-tidy-archive]");
  await advance(UNDO_MS + 1);
  expect(removes()).toHaveLength(1);
  expect(removes()[0][1]).toMatchObject({ path: "/second" });
});

it("leaves the one question for Decide after trying every tick quietly", async () => {
  rows = ["a", "b", "c", "d", "e"].map((id) => row(id));
  archive.mockImplementation(async (id, _archived, mode) => {
    if (id === "b" && mode.quiet) {
      noteArchiveRefusal(id, NEEDS_ANSWER + "unmerged work on mc/b");
      return false;
    }
    rows = rows.map((r) => r.id === id ? { ...r, archived: true } : r);
    return true;
  });
  await show();
  await click("[data-tidy-archive]");
  expect(archive).toHaveBeenCalledTimes(5);
  expect(archive.mock.calls.every(([, , mode]) => mode.quiet)).toBe(true);
  expect(button("[role=status]").textContent).toContain("Archived 4.");
  expect(button("[data-tidy-kept]").textContent).toBe("Needs your answer: unmerged work on mc/b");
  const decide = [...document.querySelectorAll("button")].find((el) => el.textContent === "Decide");
  await act(async () => decide!.click());
  expect(archive).toHaveBeenLastCalledWith("b", true, expect.objectContaining({ quiet: false }));
  expect(button("[data-tidy-kept]")).toBeNull();
  expect(button("[role=status]").textContent).toContain("Archived 5.");
  await advance(UNDO_MS + 1);
  expect(removes().map(([, args]) => (args as { path: string }).path)).toContain("/b");
});

it("honours Keep for every chat sharing the same folder in a batch", async () => {
  rows = [row("shared"), { ...row("shared"), id: "other" }];
  archive.mockImplementation(async (id, _archived, mode) => {
    if (mode.quiet) {
      noteArchiveRefusal(id, NEEDS_ANSWER + "unmerged work on mc/shared");
      return false;
    }
    if (id === "shared") mode.keepFolder();
    rows = rows.map((r) => r.id === id ? { ...r, archived: true } : r);
    return true;
  });
  await show();
  await click("[data-tidy-archive]");
  for (const id of ["shared", "other"]) {
    const decide = [...document.querySelectorAll<HTMLButtonElement>(`[data-tidy-row=${id}] button`)]
      .find((el) => el.textContent === "Decide");
    await act(async () => decide!.click());
  }
  expect(button("[role=status]").textContent).toContain("Archived 2.");
  await advance(UNDO_MS + 1);
  expect(removes()).toHaveLength(0);
});

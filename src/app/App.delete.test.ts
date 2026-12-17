// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { ask } from "@tauri-apps/plugin-dialog";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { formatSessionTitle, newSession, type Session } from "../features/sessions/model/session";
import { newTab } from "../features/workspace/model/layout";

vi.mock("@tauri-apps/plugin-dialog", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@tauri-apps/plugin-dialog")>()),
  ask: vi.fn(),
}));
vi.mock("../features/workspace/ui/PaneTree", () => ({ PaneTree: () => null }));

let root: Root;
let sessions: Session[];
const deleted = vi.fn();
const removeWorktree = vi.fn(() => ({ projectCwd: "/tmp/project", sessionIds: [] }));
const warning = { title: "MonoCode", kind: "warning" };
const tree = { path: "/tmp/feature", branch: "mc/feature", sessionIds: [] };

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC((command, args) => {
    if (command === "session_delete") return deleted(args);
    if (command === "harness_kill" || command === "git_worktree_check_remove") return;
    if (command === "git_worktree_remove") return removeWorktree();
    if (command === "git_worktrees") return { worktrees: [tree] };
    if (command === "git_worktree_merge_status") {
      return { branch: tree.branch, target: "main", ahead: 1, dirty: false };
    }
    return new Promise(() => {});
  }, { shouldMockEvents: true });
  const { default: App } = await import("./App");
  sessions = ["First chat", ""].map((title) => {
    const session = newSession("codex", "/tmp/project");
    if (title) session.title = formatSessionTitle("codex", title);
    session.blocks.push({ id: "prompt", role: "user", text: "Hello" });
    return session;
  });
  sessions[0].worktreeCwd = tree.path;
  sessions[0].branch = tree.branch;
  sessions[0].mergeTarget = "main";
  const tabs = sessions.map((session) => newTab(session.id));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(createElement(App, {
    resumed: { sessions, tabs, activeTabId: tabs[0].id, projectCwd: sessions[0].cwd },
  })));
}, 30_000);

afterEach(async () => {
  await act(async () => root.unmount());
  // The harness bridge unregisters its Tauri listeners on the next tick.
  await new Promise((resolve) => setTimeout(resolve, 0));
  document.body.replaceChildren();
  localStorage.clear();
  clearMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function row(id: string) {
  return document.querySelector<HTMLElement>(`[data-session-select="${id}"]`);
}

async function pressDelete(id: string, key = "Delete") {
  await act(async () => {
    row(id)!.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
  });
}

it.each(["Delete", "Backspace"])("keeps the chat when %s is cancelled", async (key) => {
  vi.mocked(ask).mockResolvedValue(false);
  const { id } = sessions[0];
  await pressDelete(id, key);
  expect(ask).toHaveBeenCalledExactlyOnceWith('Delete "First chat"? This can’t be undone.', warning);
  expect(deleted).not.toHaveBeenCalled();
  expect(row(id)).not.toBeNull();
  expect(document.querySelector("[data-close-unmerged]")).toBeNull();
});

it.each(["Keep branch", "Discard"])("does not ask again after choosing %s", async (choice) => {
  vi.mocked(ask).mockResolvedValue(true);
  const { id } = sessions[0];
  await pressDelete(id);
  expect(deleted).not.toHaveBeenCalled();
  const button = Array.from(document.querySelectorAll<HTMLButtonElement>("[data-close-unmerged] button"))
    .find((item) => item.textContent === choice)!;
  await act(async () => button.click());
  expect(ask).toHaveBeenCalledTimes(1);
  expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: id }));
  expect(removeWorktree).toHaveBeenCalledTimes(choice === "Discard" ? 1 : 0);
});

it("deletes an untitled chat only after confirmation", async () => {
  vi.mocked(ask).mockResolvedValue(true);
  const { id } = sessions[1];
  await pressDelete(id);
  expect(ask).toHaveBeenCalledExactlyOnceWith("Delete this conversation? This can’t be undone.", warning);
  expect(deleted).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ sessionId: id }));
  expect(row(id)).toBeNull();
});

it("asks once for all chats selected in the context menu", async () => {
  vi.mocked(ask).mockResolvedValue(true);
  for (const { id } of sessions) {
    await act(async () => {
      row(id)!.dispatchEvent(new MouseEvent("click", { bubbles: true, ctrlKey: true }));
    });
  }
  await act(async () => {
    row(sessions[0].id)!.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true }));
  });
  const item = Array.from(document.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'))
    .find((button) => button.textContent?.startsWith("Delete"))!;
  await act(async () => item.click());
  expect(ask).toHaveBeenCalledExactlyOnceWith("Delete 2 selected conversations? This can’t be undone.", warning);
  expect(deleted).toHaveBeenCalledTimes(2);
  for (const { id } of sessions) {
    expect(deleted).toHaveBeenCalledWith(expect.objectContaining({ sessionId: id }));
  }
});

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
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
vi.mock("../../workspace/ui/PaneTree", () => ({ PaneTree: () => null }));
vi.mock("../../../platform/errors/report", async (original) => ({
  ...(await original<typeof import("../../../platform/errors/report")>()),
  report: vi.fn(),
}));

it("asks only on Decide, fails closed on a lost status and never forces a discard", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  const session = {
    ...newSession("codex", "/tmp/project"),
    branch: "mc/x", mergeTarget: "main", worktreeCwd: "/tmp/project-worktrees/x",
  };
  session.blocks.push({ id: "prompt", role: "user", text: "Hello" });
  let fail = false;
  const mutations = vi.fn();
  mockIPC((command) => {
    if (command === "git_worktree_merge_status") {
      if (fail) throw new Error("unavailable");
      return { branch: "mc/x", target: "main", ahead: 1, dirty: false };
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

    fail = true;
    const decide = { quiet: false as const, keepFolder: vi.fn() };
    await expect(control.onArchive(session.id, true, decide)).rejects.toThrow("Could not check");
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

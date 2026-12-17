// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { newSession } from "../features/sessions/model/session";
import { lastProjectPath } from "../features/projects/model/recents";
import { newTab } from "../features/workspace/model/layout";
import { LEARN_CHAT_EVENT } from "../features/learning/model/tutor";

type SidebarProps = ComponentProps<typeof import("./shell/Sidebar").Sidebar>;
const { sidebar, toasts, pane } = vi.hoisted(() => ({
  sidebar: vi.fn((_props: SidebarProps) => null),
  pane: vi.fn((_props: { sessions: ReturnType<typeof newSession>[] }) => null),
  toasts: vi.fn((_props: { onFocusSession: (id: string) => void }) => null),
}));
vi.mock("./shell/Sidebar", () => ({ Sidebar: sidebar }));
vi.mock("../features/sessions/ui/ApprovalToasts", () => ({ ApprovalToasts: toasts }));
vi.mock("../features/workspace/ui/PaneTree", () => ({ PaneTree: pane }));
vi.mock("../features/settings/ui/SettingsView", () => ({ SettingsView: () => null }));
vi.mock("../features/inbox/ui/InboxView", () => ({ InboxView: () => null }));
vi.mock("../features/search/ui/SearchView", () => ({ SearchView: () => null }));
vi.mock("../features/notes/ui/NotesView", () => ({ NotesView: () => null }));
vi.mock("../features/automations/ui/AutomationsView", () => ({ AutomationsView: () => null }));
vi.mock("../features/learning/ui/LearnView", () => ({ LearnView: () => null }));
vi.mock("../features/learning/ui/PlayView", () => ({ PlayView: () => null }));

it("reveals an open chat in another project from an approval over an app view", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC(() => new Promise(() => {}), { shouldMockEvents: true });
  const root = createRoot(document.createElement("div"));
  try {
    const { default: App } = await import("./App");
    const sessions = [newSession("codex", "/tmp/a"), newSession("codex", "/tmp/b")];
    const tabs = sessions.map((session) => newTab(session.id));
    await act(async () => root.render(createElement(App, {
      resumed: { sessions, tabs, activeTabId: tabs[0].id, projectCwd: sessions[0].cwd },
    })));
    const views = [
      ["onOpenSettings", "settingsOpen"],
      ["onOpenInbox", "inboxActive"],
      ["onSearch", "searchActive"],
      ["onOpenNotes", "notesActive"],
      ["onOpenAutomations", "automationsActive"],
      ["onOpenLearn", "learnActive"],
      ["onOpenPlay", "playActive"],
    ] as const;
    for (const [index, [open, active]] of views.entries()) {
      const target = sessions[(index + 1) % 2];
      await act(async () => sidebar.mock.lastCall![0][open]!());
      expect(sidebar.mock.lastCall![0][active]).toBe(true);
      await act(async () => toasts.mock.lastCall![0].onFocusSession(target.id));
      expect.soft(lastProjectPath()).toBe(target.cwd);
      expect.soft(sidebar.mock.lastCall![0]).toMatchObject({
        [active]: false,
        cwd: target.cwd,
        activeSessionId: target.id,
      });
    }
  } finally {
    await act(async () => root.unmount());
    // The harness bridge unregisters its listeners in the next task.
    await new Promise((resolve) => setTimeout(resolve, 0));
    clearMocks();
    vi.unstubAllGlobals();
  }
}, 30_000);

it("restores learning tabs after settings and opens an unsent tutor draft in the course folder", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC(() => new Promise(() => {}), { shouldMockEvents: true });
  const root = createRoot(document.createElement("div"));
  const props = () => sidebar.mock.lastCall![0];
  try {
    const { default: App } = await import("./App");
    const session = newSession("codex", "/tmp/a");
    const tab = newTab(session.id);
    await act(async () => root.render(createElement(App, {
      resumed: { sessions: [session], tabs: [tab], activeTabId: tab.id, projectCwd: session.cwd },
    })));
    for (const [open, active] of [["onOpenPlay", "playActive"], ["onOpenLearn", "learnActive"]] as const) {
      await act(async () => props()[open]!());
      await act(async () => props().onOpenSettings!());
      expect(props()[active]).toBe(false);
      await act(async () => props().onCloseSettings!());
      expect(props()[active]).toBe(true);
    }
    const detail = { cwd: "/tmp/demo", title: "Learn · Demo", prompt: "Demo prompt" };
    await act(async () => {
      window.dispatchEvent(new CustomEvent(LEARN_CHAT_EVENT, { detail }));
    });
    expect(props()).toMatchObject({ cwd: detail.cwd, learnActive: false, playActive: false, tab: "sessions" });
    const draft = pane.mock.lastCall![0].sessions.find((s) => s.id === props().activeSessionId);
    expect(draft).toMatchObject({ title: detail.title, cwd: detail.cwd, composerSeed: detail.prompt, blocks: [] });
    expect(draft?.busy).toBeFalsy();
  } finally {
    await act(async () => root.unmount());
    await new Promise((resolve) => setTimeout(resolve, 0));
    clearMocks();
    vi.unstubAllGlobals();
  }
}, 30_000);

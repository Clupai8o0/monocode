// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { newSession } from "../features/sessions/model/session";
import { lastProjectPath } from "../features/projects/model/recents";
import { newTab } from "../features/workspace/model/layout";

type SidebarProps = ComponentProps<typeof import("./shell/Sidebar").Sidebar>;
const { sidebar, toasts } = vi.hoisted(() => ({
  sidebar: vi.fn((_props: SidebarProps) => null),
  toasts: vi.fn((_props: { onFocusSession: (id: string) => void }) => null),
}));
vi.mock("./shell/Sidebar", () => ({ Sidebar: sidebar }));
vi.mock("../features/sessions/ui/ApprovalToasts", () => ({ ApprovalToasts: toasts }));
vi.mock("../features/workspace/ui/PaneTree", () => ({ PaneTree: () => null }));
vi.mock("../features/settings/ui/SettingsView", () => ({ SettingsView: () => null }));
vi.mock("../features/inbox/ui/InboxView", () => ({ InboxView: () => null }));
vi.mock("../features/search/ui/SearchView", () => ({ SearchView: () => null }));
vi.mock("../features/notes/ui/NotesView", () => ({ NotesView: () => null }));
vi.mock("../features/automations/ui/AutomationsView", () => ({ AutomationsView: () => null }));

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
    clearMocks();
    vi.unstubAllGlobals();
  }
}, 30_000);

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { expect, it, vi } from "vitest";
import { newSession, type Session } from "../features/sessions/model/session";
import { CONTINUE_PROMPT } from "../features/sessions/model/inFlight";
import { lastProjectPath } from "../features/projects/model/recents";
import { newTab } from "../features/workspace/model/layout";
import { LEARN_CHAT_EVENT } from "../features/learning/model/tutor";
import { createMono, removeMono, saveMonoSessionId } from "../features/monos/model/mono";
import { clearComposerDraft, getComposerDraft, setComposerDraft } from "../features/sessions/model/draftCache";

type SidebarProps = ComponentProps<typeof import("./shell/Sidebar").Sidebar>;
type PaneProps = ComponentProps<typeof import("../features/workspace/ui/PaneTree").PaneTree>;
const { sidebar, toasts, pane } = vi.hoisted(() => ({
  sidebar: vi.fn((_props: SidebarProps) => null),
  pane: vi.fn((_props: PaneProps) => null),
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

async function withWorkspace(sessions: Session[], check: () => Promise<void>) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC(() => new Promise(() => {}), { shouldMockEvents: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const { default: App } = await import("./App");
    const tabs = sessions.map((session) => newTab(session.id));
    await act(async () => root.render(createElement(App, {
      resumed: { sessions, tabs, activeTabId: tabs[0].id, projectCwd: sessions[0].cwd },
    })));
    await check();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    // The harness bridge removes its Tauri listeners on the next timer tick.
    await new Promise((resolve) => setTimeout(resolve, 0));
    clearMocks();
    vi.unstubAllGlobals();
  }
}

it("opens a suggested Mono with an unsent prompt after its existing draft", async () => {
  const source = newSession("codex", "/repo");
  const target = newSession("codex", "/mono");
  const mono = createMono();
  saveMonoSessionId(mono.id, target.id);
  setComposerDraft(source.id, "Keep this");
  setComposerDraft(target.id, "In progress");
  try {
    await withWorkspace([source, target], async () => {
      const props = () => pane.mock.lastCall![0];
      const before = props().composerFocusToken;
      await act(async () => props().onOpenMono!(mono.id, "Fix this conflict in /repo."));
      expect(getComposerDraft(source.id)).toBe("Keep this");
      expect(getComposerDraft(target.id)).toBe("In progress\nFix this conflict in /repo.");
      expect(props().composerFocusToken).toBeGreaterThan(before ?? 0);
      expect(document.activeElement).toBeInstanceOf(HTMLTextAreaElement);
      expect((document.activeElement as HTMLTextAreaElement).value).toBe(getComposerDraft(target.id));
      expect(props().sessions.find((s) => s.id === target.id)?.blocks).toEqual([]);
    });
  } finally {
    clearComposerDraft(source.id);
    clearComposerDraft(target.id);
    removeMono(mono.id);
  }
}, 30_000);

it("reveals an open chat in another project from an approval over an app view", async () => {
  const sessions = [newSession("codex", "/tmp/a"), newSession("codex", "/tmp/b")];
  await withWorkspace(sessions, async () => {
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
  });
}, 30_000);

it("keeps habit limits on quota resume and handoff but clears relay limits on a typed turn", async () => {
  const habitTurn = { runtimeMode: "supervised", clientOnly: true } as const;
  const limited = (): Session => ({
    ...newSession("codex", "/tmp/a"),
    worktreeCwd: "/tmp/a-worktree",
    blocks: [{ id: "u1", role: "user", text: "Review this" }],
    usageLimit: {},
    habitTurn,
  });
  const [resume, handoff, typed] = [limited(), limited(), limited()];
  const props = () => pane.mock.lastCall![0];
  await withWorkspace([resume, handoff, typed], async () => {
    await act(async () => props().onUsageLimitResume(resume.id));
    await act(async () => props().freshHandoff!.onHandOff(handoff.id));
    await act(async () => { props().onSubmit(typed.id, CONTINUE_PROMPT, []); });
    const sessions = props().sessions;
    expect(sessions.find((s) => s.id === resume.id)).toMatchObject({ habitTurn, usageLimit: undefined });
    expect(sessions.find((s) => s.handedOffFrom?.sessionId === handoff.id))
      .toMatchObject({ habitDelegation: habitTurn });
    expect(sessions.find((s) => s.id === typed.id)).toMatchObject({ habitTurn: undefined, usageLimit: undefined });
  });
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

// @vitest-environment happy-dom
import { act, createElement, type ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { emit } from "@tauri-apps/api/event";
import { expect, it, vi } from "vitest";
import { newSession, type Session } from "../features/sessions/model/session";
import type { SessionSummary } from "../features/sessions/data/sessionStore";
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

async function withWorkspace(
  sessions: Session[],
  check: () => Promise<void>,
  history: SessionSummary[] = [],
  ipc: Parameters<typeof mockIPC>[0] = () => new Promise(() => {}),
) {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC(ipc, { shouldMockEvents: true });
  const container = document.body.appendChild(document.createElement("div"));
  const root = createRoot(container);
  try {
    const { default: App } = await import("./App");
    const tabs = sessions.map((session) => newTab(session.id));
    await act(async () => root.render(createElement(App, {
      history,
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

function sendReport(sessionId: string, action = "start", runId = "r") {
  const id = crypto.randomUUID();
  return emit("monocode-control-request", {
    id, requestId: id, sessionId, namespace: "app", action: "runs.report",
    input: { action, id: runId, ...(action === "start" ? { route: "codex" } : {}) },
  });
}

async function reportRun(sessionId: string, action = "start") {
  await act(async () => sendReport(sessionId, action));
}

it("marks only finished turns unseen while background runs keep their working mark", async () => {
  const other = newSession("claude", "/repo");
  const turn = { ...newSession("claude", "/repo"), busy: true };
  const props = () => sidebar.mock.lastCall![0];
  await withWorkspace([newSession("codex", "/repo"), other, turn], async () => {
    await reportRun(turn.id);
    await act(async () => { pane.mock.lastCall![0].onStop(turn.id); });
    expect(props().busySessionIds.has(turn.id)).toBe(true);
    expect(props().unseenFinishedIds).toEqual(new Set([turn.id]));
    await reportRun(other.id);
    expect(props().busySessionIds.has(other.id)).toBe(true);
    await reportRun(other.id, "end");
    expect(props().busySessionIds.has(other.id)).toBe(false);
    expect(props().unseenFinishedIds).toEqual(new Set([turn.id]));
  });
}, 30_000);

it("accepts a first report from an unvisited project only for a saved, unarchived chat", async () => {
  const saved = newSession("claude", "/unvisited");
  const archived = newSession("claude", saved.cwd);
  const deleted = newSession("claude", saved.cwd);
  const replies: boolean[] = [];
  await withWorkspace([newSession("codex", "/repo")], async () => {
    // The transcript was prefetched before deletion. The current listing omits it.
    await act(async () => sidebar.mock.lastCall![0].onPrefetchSession!(deleted.id));
    await reportRun(saved.id);
    await reportRun(archived.id);
    await reportRun(deleted.id);
    await reportRun("missing");
    expect(replies).toEqual([true, false, false, false]);
    expect(sidebar.mock.lastCall![0].busySessionIds).toEqual(new Set([saved.id]));
    expect(pane.mock.lastCall![0].sessions).toHaveLength(1);
  }, [], (cmd, args) => {
    const { sessionId, cwd, response } = args as { sessionId: string; cwd: string; response: { ok: boolean } };
    if (cmd === "control_reply") return replies.push(response.ok);
    if (cmd === "session_get") return [saved, archived, deleted].find((s) => s.id === sessionId) ?? null;
    if (cmd === "session_list_by_project" && cwd === saved.cwd)
      return [saved, { ...archived, archived: true }];
    return new Promise(() => {});
  });
}, 30_000);

it("keeps a first report from another project when a purge lands mid-read", async () => {
  const saved = newSession("claude", "/unvisited");
  const purged = { ...newSession("claude", "/purged"), createdAt: 1, updatedAt: 1 };
  const replies: boolean[] = [];
  let finishRead: (session: Session) => void = () => {};
  await withWorkspace([newSession("codex", "/repo")], async () => {
    await reportRun(saved.id);
    await act(async () => sidebar.mock.lastCall![0].onRemoveProject!(purged.cwd, { purgeData: true }));
    await act(async () => finishRead(saved));
    expect(replies).toEqual([true]);
    expect(sidebar.mock.lastCall![0].busySessionIds).toEqual(new Set([saved.id]));
  }, [purged], (cmd, args) => {
    const { cwd, response } = args as { cwd: string; response: { ok: boolean } };
    if (cmd === "control_reply") return replies.push(response.ok);
    if (cmd === "session_get") return new Promise<Session>((resolve) => { finishRead = resolve; });
    if (cmd === "session_list_by_project" && cwd === saved.cwd) return [saved];
    return new Promise(() => {});
  });
}, 30_000);

it("rejects a first report whose project was purged while it was being read", async () => {
  const saved = newSession("claude", "/purged");
  const row = { ...newSession("claude", "/purged"), createdAt: 1, updatedAt: 1 };
  const replies: boolean[] = [];
  let finishList: (rows: Session[]) => void = () => {};
  let listings = 0;
  let purging = false;
  await withWorkspace([newSession("codex", "/repo")], async () => {
    await reportRun(saved.id);
    expect(listings).toBe(1);
    purging = true;
    await act(async () => sidebar.mock.lastCall![0].onRemoveProject!(row.cwd, { purgeData: true }));
    // Storage finishes the purge before the older listing comes back.
    for (let i = 0; i < 5; i++) await act(async () => { await Promise.resolve(); });
    await act(async () => finishList([saved]));
    expect(replies).toEqual([false]);
    expect(sidebar.mock.lastCall![0].busySessionIds.has(saved.id)).toBe(false);
  }, [row], (cmd, args) => {
    const { cwd, response } = args as { cwd: string; response: { ok: boolean } };
    if (cmd === "control_reply") return replies.push(response.ok);
    if (cmd === "session_get") return saved;
    if (cmd === "session_list_by_project" && cwd === saved.cwd) {
      if (listings++) return [];
      return new Promise<Session[]>((resolve) => { finishList = resolve; });
    }
    // Let the purge's own storage calls finish.
    return purging ? undefined : new Promise(() => {});
  });
}, 30_000);

it("rejects late reports from purged history while storage deletion is pending", async () => {
  const row = { ...newSession("claude", "/purged"), createdAt: 1, updatedAt: 1 };
  const props = () => sidebar.mock.lastCall![0];
  const replies: boolean[] = [];
  await withWorkspace([newSession("codex", "/repo")], async () => {
    await reportRun(row.id);
    expect(props().busySessionIds.has(row.id)).toBe(true);
    await act(async () => props().onRemoveProject!(row.cwd, { purgeData: true }));
    await reportRun(row.id);
    expect(replies).toEqual([true, false]);
    expect(props().busySessionIds.has(row.id)).toBe(false);
  }, [row], (cmd, args) => {
    if (cmd === "control_reply") return replies.push((args as { response: { ok: boolean } }).response.ok);
    return new Promise(() => {});
  });
}, 30_000);

it.each(["archived", "deleted"])("drops a detached run when refreshed history shows its chat was %s", async (status) => {
  const row = { ...newSession("claude", "/repo"), createdAt: 1, updatedAt: 1 };
  let refresh!: (rows: SessionSummary[]) => void;
  const history = new Promise<SessionSummary[]>((resolve) => { refresh = resolve; });
  let lists = 0;
  const props = () => sidebar.mock.lastCall![0];
  await withWorkspace([newSession("codex", row.cwd)], async () => {
    await reportRun(row.id);
    expect(props().busySessionIds.has(row.id)).toBe(true);
    await act(async () => refresh(status === "archived" ? [{ ...row, archived: true }] : []));
    expect(props().busySessionIds.has(row.id)).toBe(false);
  }, [], (cmd) => {
    if (cmd === "session_get") return row;
    if (cmd === "session_list_by_project") return ++lists === 1 ? history : [row];
    return new Promise(() => {});
  });
}, 30_000);

it("keeps overlapping reports in order for a detached chat", async () => {
  const row = { ...newSession("claude", "/other"), createdAt: 1, updatedAt: 1 };
  const replies: string[][] = [];
  await withWorkspace([newSession("codex", "/repo")], async () => {
    await reportRun(row.id);
    await act(async () => {
      await Promise.all([sendReport(row.id, "end"), sendReport(row.id, "start", "next")]);
    });
    expect(replies).toEqual([["r"], [], ["next"]]);
  }, [row], (cmd, args) => {
    if (cmd !== "control_reply") return new Promise(() => {});
    const { response } = args as { response: { result: { runs: { id: string }[] } } };
    return replies.push(response.result.runs.map((run) => run.id));
  });
}, 30_000);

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

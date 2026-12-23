import { beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ask } from "@tauri-apps/plugin-dialog";
import { forgetHarnessSession } from "../../integrations/harness/core/registry";
import { killAllChildren } from "../../integrations/harness/core/child";
import { newSession } from "../../features/sessions/model/session";
import { newTab, newTerminalFile, newTerminalWorkspaceTab } from "../../features/workspace/model/layout";
import {
  abortQuit,
  askQuitConfirmation,
  closeBusyWindow,
  commitQuit,
  confirmReload,
  isQuitSaving,
  reapWindowRuntime,
  reportQuitPoll,
  setQuitWorkspace,
} from "./appLifecycle";
import { createProjectTerminal, type DockSide } from "../../features/projects/model/projectTerminal";
import {
  collectWorkspaceSnapshot,
  hydrateWorkspaceSnapshot,
  parseWorkspaceSnapshot,
} from "../../features/workspace/model/workspaceSnapshot";
import {
  getSession,
  loadWorkspaceSnapshot,
  replaceInFlightSessions,
  saveWorkspaceSnapshot,
  upsertSession,
} from "../../features/sessions/data/sessionStore";
import { reconcileProjectReturn } from "../../features/projects/model/projectReturn";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("@tauri-apps/plugin-dialog", () => ({
  ask: vi.fn().mockResolvedValue(true),
}));
vi.mock("./windowTransferBootstrap", () => ({
  loadWindowTransfer: vi.fn().mockResolvedValue(null),
}));
vi.mock("../../features/sessions/data/sessionStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../features/sessions/data/sessionStore")>();
  return {
    ...actual,
    loadWorkspaceSnapshot: vi.fn().mockResolvedValue(null),
    listInFlightSessions: vi.fn().mockResolvedValue([]),
    listSessionsByProject: vi.fn().mockResolvedValue([]),
    getSession: vi.fn().mockResolvedValue(null),
    upsertSession: vi.fn(actual.upsertSession),
    replaceInFlightSessions: vi.fn(actual.replaceInFlightSessions),
  };
});
vi.mock("../../integrations/harness/core/registry", () => ({
  bindHarnessSession: vi.fn(),
  isLiveHarness: vi.fn(),
  forgetHarnessSession: vi.fn().mockResolvedValue(undefined),
}));
vi.mock("../../integrations/harness/core/child", () => ({
  killAllChildren: vi.fn().mockResolvedValue(undefined),
}));

describe("project choices through lifecycle saves", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ask).mockResolvedValue(true);
    vi.mocked(loadWorkspaceSnapshot).mockResolvedValue(null);
  });

  function workspace() {
    const sessions = ["a1", "a2", "b1", "b2"].map((id) => ({
      ...newSession("cursor", id.startsWith("a") ? "/alpha" : "/beta"),
      id,
    }));
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    const memory = new Map([
      ["/alpha", "a2"],
      ["/beta", "b2"],
    ]);
    return {
      sessions,
      tabs,
      memory,
      activeTabId: "tab-b2",
      projectCwd: "/beta",
    };
  }

  function lastSavedMemory() {
    const call = vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "workspace_set_snapshot")
      .at(-1);
    const args = call?.[1];
    const snapshot =
      args && typeof args === "object" && "snapshot" in args
        ? parseWorkspaceSnapshot(args.snapshot)
        : null;
    expect(snapshot).not.toBeNull();
    return snapshot
      ? hydrateWorkspaceSnapshot(snapshot, new Map())?.projectReturnMemory
      : undefined;
  }

  it("keeps both project choices in the final quit save after autosave", async () => {
    const state = workspace();
    const { handleQuitRequested, setQuitWorkspace } =
      await import("./appLifecycle");
    await saveWorkspaceSnapshot(
      collectWorkspaceSnapshot(
        state.tabs,
        state.sessions,
        state.activeTabId,
        state.projectCwd,
        state.memory,
      ),
    );
    const release = setQuitWorkspace(
      () => state.sessions,
      () => state.tabs,
      () => state.activeTabId,
      () => state.projectCwd,
      () => [],
      () => state.memory,
      vi.fn(),
    );
    try {
      await handleQuitRequested();
      expect([...(lastSavedMemory() ?? [])]).toEqual([...state.memory]);
      expect(
        vi
          .mocked(invoke)
          .mock.calls.filter(
            ([command]) => command === "workspace_set_snapshot",
          ),
      ).toHaveLength(2);
    } finally {
      release();
    }
  });

  it("reads committed selection from live getters before autosave", async () => {
    const state = workspace();
    const { handleQuitRequested, setQuitWorkspace } =
      await import("./appLifecycle");
    state.activeTabId = "tab-a1";
    state.projectCwd = "/alpha";
    const readMemory = () => reconcileProjectReturn(state);
    const release = setQuitWorkspace(
      () => state.sessions,
      () => state.tabs,
      () => state.activeTabId,
      () => state.projectCwd,
      () => [],
      readMemory,
      vi.fn(),
    );
    try {
      await handleQuitRequested();
      expect(lastSavedMemory()?.get("/alpha")).toBe("a1");
      expect(lastSavedMemory()?.get("/beta")).toBe("b2");
    } finally {
      release();
    }
  });

  it("preserves choices through unload persistence used by idle close", async () => {
    const state = workspace();
    const { persistQuitState } = await import("./appLifecycle");
    await persistQuitState(
      state.sessions,
      state.tabs,
      state.activeTabId,
      state.projectCwd,
      state.memory,
      "unload",
    );
    expect([...(lastSavedMemory() ?? [])]).toEqual([...state.memory]);
  });

  it("preserves choices when closing a busy window", async () => {
    const state = workspace();
    state.sessions[3].busy = true;
    const release = setQuitWorkspace(
      () => state.sessions,
      () => state.tabs,
      () => state.activeTabId,
      () => state.projectCwd,
      () => [],
      () => state.memory,
      vi.fn(),
    );
    try {
      await closeBusyWindow();
      expect([...(lastSavedMemory() ?? [])]).toEqual([...state.memory]);
      expect(invoke).toHaveBeenCalledWith("destroy_window");
    } finally {
      release();
    }
  });

  it("preserves resumed choices when quitting before App registers live getters", async () => {
    const state = workspace();
    state.sessions[0].worktreeCwd = "/alpha-worktrees/feature";
    vi.mocked(loadWorkspaceSnapshot).mockResolvedValue(
      collectWorkspaceSnapshot(
        state.tabs,
        state.sessions,
        state.activeTabId,
        state.projectCwd,
        state.memory,
      ),
    );
    const { handleQuitRequested } = await import("./appLifecycle");
    await handleQuitRequested();
    expect([...(lastSavedMemory() ?? [])]).toEqual([...state.memory]);
    const args = vi.mocked(invoke).mock.calls
      .filter(([command]) => command === "workspace_set_snapshot").at(-1)?.[1];
    const saved = args && typeof args === "object" && "snapshot" in args
      ? parseWorkspaceSnapshot(args.snapshot) : null;
    expect(saved?.sessions.find((session) => session.id === "a1")?.worktreeCwd)
      .toBe("/alpha-worktrees/feature");
  });
});

describe("closing a busy window", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ask).mockResolvedValue(true);
  });

  function workspace() {
    const session = newSession("cursor", "C:/test");
    session.busy = true;
    session.blocks = [{ id: "user", role: "user", text: "test" }];
    const tab = newTab(session.id);
    const release = setQuitWorkspace(
      () => [session],
      () => [tab],
      () => tab.id,
      () => session.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
    );
    return { session, release };
  }

  it("reaps only this window's sessions and terminals on unload", async () => {
    const session = newSession("cursor", "/here");
    const tab = newTerminalFile("/here");
    const dock = newTerminalFile("/here");
    await reapWindowRuntime(
      [session],
      [newTab(session.id), newTerminalWorkspaceTab(tab)],
      [createProjectTerminal("/here", dock)],
    );
    expect(forgetHarnessSession).toHaveBeenCalledWith("cursor", session.id);
    expect(invoke).toHaveBeenCalledWith("pty_kill", { id: tab.id });
    expect(invoke).toHaveBeenCalledWith("pty_kill", { id: dock.id });
    expect(killAllChildren).not.toHaveBeenCalled();
  });

  it("stops only its sessions and destroys only its window", async () => {
    const { session, release } = workspace();
    try {
      await closeBusyWindow();
      expect(ask).toHaveBeenCalled();
      expect(forgetHarnessSession).toHaveBeenCalledWith("cursor", session.id);
      expect(killAllChildren).not.toHaveBeenCalled();
      expect(invoke).toHaveBeenCalledWith("destroy_window");
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(([command]) => command === "confirm_quit"),
      ).toBe(false);
    } finally {
      release();
    }
  });

  it("saves what finished while the question was open, without a stop note", async () => {
    const { session, release } = workspace();
    vi.mocked(ask).mockImplementationOnce(async () => {
      session.busy = false;
      session.blocks.push({ id: "reply", role: "assistant", text: "done" });
      return true;
    });
    try {
      await closeBusyWindow();
      expect(
        vi.mocked(upsertSession).mock.lastCall?.[0].blocks.map((b) => b.text),
      ).toEqual(["test", "done"]);
      expect(vi.mocked(replaceInFlightSessions)).toHaveBeenLastCalledWith([]);
    } finally {
      release();
      abortQuit();
    }
  });

  it("leaves the window and sessions running when closing is cancelled", async () => {
    const { release } = workspace();
    vi.mocked(ask).mockResolvedValue(false);
    try {
      await closeBusyWindow();
      expect(forgetHarnessSession).not.toHaveBeenCalled();
      expect(killAllChildren).not.toHaveBeenCalled();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      release();
    }
  });
});

describe("coordinated quit", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ask).mockResolvedValue(true);
  });

  function busyWorkspace() {
    const session = newSession("cursor", "C:/test");
    session.busy = true;
    session.blocks = [{ id: "user", role: "user", text: "test" }];
    const tab = newTab(session.id);
    return setQuitWorkspace(
      () => [session],
      () => [tab],
      () => tab.id,
      () => session.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
    );
  }

  function invokedWith(command: string) {
    return vi
      .mocked(invoke)
      .mock.calls.find(([name]) => name === command)?.[1];
  }

  it("reports this window's live turns to the coordinator", async () => {
    const release = busyWorkspace();
    try {
      await reportQuitPoll(7);
      expect(invokedWith("quit_poll_reply")).toEqual({ id: 7, inFlight: 1 });
    } finally {
      release();
    }
  });

  it("counts a running Inbox Ask, which cannot be resumed", async () => {
    const session = newSession("cursor", "C:/test");
    session.busy = true;
    session.inboxAsk = true;
    const tab = newTab(session.id);
    const release = setQuitWorkspace(
      () => [session],
      () => [tab],
      () => tab.id,
      () => session.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
    );
    try {
      await reportQuitPoll(1);
      expect(invokedWith("quit_poll_reply")).toEqual({ id: 1, inFlight: 1 });
    } finally {
      release();
    }
  });

  it("counts, notes and resumes a closed chat whose outside model is running", async () => {
    const saved = newSession("claude", "/tmp/closed");
    saved.blocks = [{ id: "user", role: "user", text: "build it" }];
    const run = {
      id: "r1",
      route: "codex:gpt-6.1-sol",
      task: "build" as const,
      startedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const open = newSession("claude", "/tmp/open");
    const tab = newTab(open.id);
    vi.mocked(getSession).mockResolvedValueOnce(saved);
    const release = setQuitWorkspace(
      () => [open],
      () => [tab],
      () => tab.id,
      () => open.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
      () => null,
      undefined,
      () => [{ ...saved, blocks: [], modelRuns: [run] }],
    );
    try {
      await reportQuitPoll(9);
      expect(invokedWith("quit_poll_reply")).toEqual({ id: 9, inFlight: 1 });
      const { handleQuitRequested } = await import("./appLifecycle");
      expect(await handleQuitRequested()).toBe(true);
      expect(vi.mocked(replaceInFlightSessions)).toHaveBeenLastCalledWith([
        { sessionId: saved.id, cwd: "/tmp/closed" },
      ]);
      const written = vi
        .mocked(upsertSession)
        .mock.calls.map(([session]) => session)
        .find((session) => session.id === saved.id);
      expect(written?.blocks.map((block) => block.text)).toEqual([
        "build it",
        "Background work stopped when MonoCode quit: GPT-6.1 Sol.",
      ]);
    } finally {
      release();
    }
  });

  it("calls the quit off when a closed chat cannot be read, and skips one that finished meanwhile", async () => {
    const saved = newSession("claude", "/tmp/closed");
    saved.blocks = [{ id: "user", role: "user", text: "build it" }];
    const run = {
      id: "r1",
      route: "codex:gpt-6.1-sol",
      task: "build" as const,
      startedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const open = newSession("claude", "/tmp/open");
    const tab = newTab(open.id);
    let closed = [{ ...saved, blocks: [], modelRuns: [run] }];
    const release = setQuitWorkspace(
      () => [open],
      () => [tab],
      () => tab.id,
      () => open.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
      () => null,
      undefined,
      () => closed,
    );
    try {
      const { handleQuitRequested } = await import("./appLifecycle");
      vi.mocked(getSession).mockRejectedValueOnce(new Error("disk"));
      expect(await handleQuitRequested()).toBe(false);
      // Another window calls it off mid-read: saving must stay on here.
      vi.mocked(getSession).mockImplementationOnce(async () => {
        abortQuit();
        return saved;
      });
      expect(await handleQuitRequested()).toBe(false);
      expect(isQuitSaving()).toBe(false);
      vi.mocked(getSession).mockImplementationOnce(async () => {
        closed = [];
        return saved;
      });
      expect(await handleQuitRequested()).toBe(true);
      expect(vi.mocked(replaceInFlightSessions)).toHaveBeenLastCalledWith([]);
    } finally {
      release();
    }
  });

  it("saves a chat that closes with a running model while others are read", async () => {
    const run = {
      id: "r1",
      route: "codex:gpt-6.1-sol",
      task: "build" as const,
      startedAt: Date.now(),
      expiresAt: Date.now() + 60_000,
    };
    const first = newSession("claude", "/tmp/first");
    const late = newSession("claude", "/tmp/late");
    for (const session of [first, late]) {
      session.blocks = [{ id: "user", role: "user", text: "build it" }];
    }
    const tab = newTab(late.id);
    // An earlier test's quit went through, and nothing exits here.
    abortQuit();
    let savingDuringRead = true;
    let open = [{ ...late, modelRuns: [run] }];
    let closed = [{ ...first, blocks: [], modelRuns: [run] }];
    vi.mocked(getSession)
      .mockImplementationOnce(async () => {
        // Its last messages must still reach the disk here.
        savingDuringRead = isQuitSaving();
        open = [];
        closed = [...closed, { ...late, blocks: [], modelRuns: [run] }];
        return first;
      })
      .mockResolvedValueOnce(first)
      .mockResolvedValueOnce(late);
    const release = setQuitWorkspace(
      () => open,
      () => [tab],
      () => tab.id,
      () => late.cwd,
      () => [],
      () => new Map(),
      vi.fn(),
      () => null,
      undefined,
      () => closed,
    );
    try {
      const { handleQuitRequested } = await import("./appLifecycle");
      expect(await handleQuitRequested()).toBe(true);
      const refs = vi.mocked(replaceInFlightSessions).mock.lastCall?.[0] ?? [];
      expect(refs.map((ref) => ref.sessionId).sort()).toEqual(
        [first.id, late.id].sort(),
      );
      expect(savingDuringRead).toBe(false);
      expect(isQuitSaving()).toBe(true);
      abortQuit();
      expect(isQuitSaving()).toBe(false);
    } finally {
      release();
    }
  });

  it("reports nothing from a window with no workspace yet", async () => {
    await reportQuitPoll(2);
    expect(invokedWith("quit_poll_reply")).toEqual({ id: 2, inFlight: 0 });
  });

  it("passes a declined dialog back as a refusal", async () => {
    vi.mocked(ask).mockResolvedValue(false);
    await askQuitConfirmation(3, 2);
    expect(invokedWith("quit_decision")).toEqual({ id: 3, confirmed: false });
  });

  it("asks once using the count from every window", async () => {
    await askQuitConfirmation(4, 5);
    expect(ask).toHaveBeenCalledTimes(1);
    expect(vi.mocked(ask).mock.calls[0]?.[0]).toContain("5");
    expect(invokedWith("quit_decision")).toEqual({ id: 4, confirmed: true });
  });

  it("tells the coordinator when a required quit write fails", async () => {
    const release = busyWorkspace();
    vi.mocked(invoke).mockImplementation((command) =>
      command === "workspace_set_snapshot"
        ? Promise.reject(new Error("disk full"))
        : Promise.resolve(undefined),
    );
    try {
      await commitQuit(6);
      expect(invokedWith("quit_ready")).toEqual({ id: 6, persisted: false });
    } finally {
      vi.mocked(invoke).mockResolvedValue(undefined);
      release();
    }
  });

  // The whole point of the handshake: no window exits on its own.
  it("persists and reports ready without exiting the app", async () => {
    const release = busyWorkspace();
    try {
      await commitQuit(9);
      expect(invokedWith("workspace_set_snapshot")).toBeDefined();
      expect(invokedWith("quit_ready")).toEqual({ id: 9, persisted: true });
      expect(
        vi
          .mocked(invoke)
          .mock.calls.some(([command]) => command === "confirm_quit"),
      ).toBe(false);
    } finally {
      release();
    }
  });
});

describe("confirming reload", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(ask).mockResolvedValue(true);
  });

  it("reloads without prompting when files are clean", async () => {
    await expect(confirmReload(false)).resolves.toBe(true);
    expect(ask).not.toHaveBeenCalled();
  });

  it("allows reload after unsaved changes are confirmed", async () => {
    await expect(confirmReload(true)).resolves.toBe(true);
    expect(ask).toHaveBeenCalledWith(
      "Reload MonoCode and discard unsaved changes?",
      {
        title: "MonoCode",
        kind: "warning",
        okLabel: "Reload",
      },
    );
  });

  it("cancels reload when unsaved changes are kept", async () => {
    vi.mocked(ask).mockResolvedValue(false);
    await expect(confirmReload(true)).resolves.toBe(false);
  });
});

describe("remembering the terminal dock side across restarts", () => {
  // The lifecycle caches its boot resume in module state, and the suites
  // above have already consumed it — reset for a clean quit/restore cycle.
  beforeEach(() => {
    vi.resetModules();
  });

  function dockWorkspace(side: DockSide | null) {
    const sessions = ["a1"].map((id) => ({
      ...newSession("cursor", "/alpha"),
      id,
    }));
    const tabs = sessions.map((session) => ({
      ...newTab(session.id),
      id: `tab-${session.id}`,
    }));
    return {
      sessions,
      tabs,
      activeTabId: "tab-a1",
      projectCwd: "/alpha",
      side,
    };
  }

  async function lastSavedDockSide(): Promise<DockSide | undefined | null> {
    const { invoke } = await import("@tauri-apps/api/core");
    const call = vi
      .mocked(invoke)
      .mock.calls.filter(([command]) => command === "workspace_set_snapshot")
      .at(-1);
    const args = call?.[1];
    const snapshot =
      args && typeof args === "object" && "snapshot" in args
        ? parseWorkspaceSnapshot(args.snapshot)
        : null;
    expect(snapshot).not.toBeNull();
    return snapshot?.lastDockSide;
  }

  it("saves the chosen side on a coordinated quit", async () => {
    const state = dockWorkspace("right");
    const { handleQuitRequested, setQuitWorkspace } = await import(
      "./appLifecycle"
    );
    const release = setQuitWorkspace(
      () => state.sessions,
      () => state.tabs,
      () => state.activeTabId,
      () => state.projectCwd,
      () => [],
      () => new Map(),
      vi.fn(),
      () => state.side,
    );
    try {
      await handleQuitRequested();
      expect(await lastSavedDockSide()).toBe("right");
    } finally {
      release();
    }
  });

  it("saves the side through unload persistence used by reload and tray close", async () => {
    const state = dockWorkspace("left");
    const { persistQuitState } = await import("./appLifecycle");
    await persistQuitState(
      state.sessions,
      state.tabs,
      state.activeTabId,
      state.projectCwd,
      new Map(),
      "unload",
      [],
      "left",
    );
    expect(await lastSavedDockSide()).toBe("left");
  });

  it("keeps the restored side when quitting before App registers live getters", async () => {
    const state = dockWorkspace("left");
    const store = await import("../../features/sessions/data/sessionStore");
    vi.mocked(store.loadWorkspaceSnapshot).mockResolvedValue(
      collectWorkspaceSnapshot(
        state.tabs,
        state.sessions,
        state.activeTabId,
        state.projectCwd,
        new Map(),
        [],
        "left",
      ),
    );
    const { handleQuitRequested } = await import("./appLifecycle");
    await handleQuitRequested();
    expect(await lastSavedDockSide()).toBe("left");
  });
});

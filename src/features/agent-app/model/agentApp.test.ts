// @vitest-environment happy-dom
import { modelsFor } from "../../sessions/model/models";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { recordToSession, sanitizeSessionForPersist } from "../../sessions/data/sessionStore";
import { CONTINUE_PROMPT } from "../../sessions/model/inFlight";
import { setDangerGuard } from "../../../integrations/harness/core/dangerGuard";
import {
  habitTurnForSubmit,
  newSession,
  RUNTIME_MODES,
  type Session,
} from "../../sessions/model/session";
import { rememberPastChat } from "../../monos/model/monoPastChats";
import {
  resetHarnessModelOverlays,
  setHarnessModels,
} from "../../sessions/model/models";
import {
  loadSessionFolders,
  saveSessionFolders,
} from "../../sessions/model/sessionFolders";
import { setAddedAgents } from "../../sessions/model/addedAgents";
import type { Note } from "../../notes";
import type { Artifact } from "../../artifacts/artifacts";
import type { Worktree } from "../../source-control/model/worktrees";
import { saveProviderAccount, selectProviderAccount } from "../../providers/model/providerAccounts";
import { SMOKE_ACCOUNTS_KEY, setAutoAccount, setClientSeatConfig } from "../../providers/model/autoAccount";
import { handleAgentApp, isFreshRead, notePreview, canAccessAgentAppProject, habitHandoffPatch, habitTargetDenial, requireDelegationMode, type AgentAppHost } from "./agentApp";

const runpodAgent = vi.hoisted(() => ({
  handleRunpodAction: vi.fn(async () => ({ text: "guide" })),
  appRunpodDeps: { test: true },
}));
vi.mock("../../runpod/model/runpodAgent", () => runpodAgent);

const availableHarnesses = vi.hoisted(() => new Set(["codex"]));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => availableHarnesses.has(id),
}));

const prWatch = vi.hoisted(() => ({
  prWatchSet: vi.fn(),
  prWatchClear: vi.fn(),
}));
vi.mock("../../prWatch/data/prWatchApi", () => prWatch);

const testPlatform = vi.hoisted(() => ({ windows: false }));
vi.mock("../../../platform/tauri/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("../../../platform/tauri/platform")>()),
  get IS_WIN() {
    return testPlatform.windows;
  },
}));

const note: Note = {
  id: "n1",
  slug: "plan",
  title: "Plan",
  body: "First paragraph.\n\nSecond paragraph.\n\nThird paragraph should stay out of list.",
  tags: ["work"],
  slugPending: false,
  createdAt: 1,
  updatedAt: 2,
};
const artifact: Artifact = {
  id: "artifact-1",
  kind: "document",
  title: note.title,
  body: note.body,
  createdAt: 1,
  updatedAt: 2,
};
const featureWorktree: Worktree = {
  path: "/tmp/project-worktrees/feature",
  branch: "feature",
  head: "abc123",
  isMain: false,
  locked: false,
  prunable: false,
  missing: false,
  dirty: false,
  unpushed: 0,
  sessionIds: [],
};

const storedValues = new Map<string, string>();
vi.stubGlobal("localStorage", {
  clear: () => storedValues.clear(),
  getItem: (key: string) => storedValues.get(key) ?? null,
  setItem: (key: string, value: string) => storedValues.set(key, value),
  removeItem: (key: string) => storedValues.delete(key),
});

beforeEach(() => {
  testPlatform.windows = false;
  localStorage.clear();
  setHarnessModels("codex", [
    {
      id: "codex:test",
      harness: "codex",
      name: "Test model",
      settings: [
        {
          id: "effort",
          label: "Effort",
          kind: "select",
          value: "medium",
          options: [
            { value: "medium", label: "Medium" },
            { value: "high", label: "High" },
          ],
        },
      ],
    },
  ]);
});

afterEach(() => {
  resetHarnessModelOverlays();
});

function fixture() {
  const source = newSession("codex", "/tmp/project", "codex:test");
  source.id = "lead";
  const host: AgentAppHost = {
    start: vi.fn(async () => {}),
    sessions: vi.fn(async () => [
      {
        id: "other",
        title: "Other",
        harness: "codex",
        model: "codex:test",
        busy: false,
        hasDraft: false,
        archived: false,
      },
    ]),
    session: vi.fn(async (id) =>
      id === "other" ? { ...newSession("codex", source.cwd), id } : null,
    ),
    send: vi.fn(async () => ({ alreadySubmitted: false })),
    draft: vi.fn(async () => ({ alreadySaved: false, draft: true })),
    stop: vi.fn(async () => {}),
    remove: vi.fn(async () => {}),
    worktrees: vi.fn(async () => ({
      worktrees: [
        { ...featureWorktree },
        { ...featureWorktree, path: source.cwd, isMain: true, branch: "main" },
      ],
      defaultRoot: "/tmp/project-worktrees",
    })),
    createWorktree: vi.fn(async () => ({ ...featureWorktree })),
    notes: vi.fn(async () => [note]),
    note: vi.fn(async (id) => (id === note.id ? note : null)),
    saveNote: vi.fn(async (input) => ({ ...note, ...input })),
    isMono: () => false,
  };
  return { source, host };
}

describe("agent app commands", () => {
  it.each([
    "learn.status",
    "learn.pack.read",
    "learn.roadmap.save",
    "runpod.guide",
    "runpod.status",
    "runpod.gpus",
    "runpod.propose",
    "runpod.start",
    "runpod.extend",
    "runpod.stop",
    "runpod.bill",
    "runpod.key",
    "runpod.budget",
    "runpod.limit",
    "runpod.delete",
    "runpod.image",
    "runpod.image.result",
  ])(
    "keeps %s out of client projects and linked checkouts",
    async (action) => {
      const { source, host } = fixture();
      host.policy = async () => ({ version: 1, clientFolders: ["/clients"], projects: {} });
      host.canonical = async (path) => path.replace("/alias", "/clients");
      source.cwd = "/clients/app";
      await expect(handleAgentApp(source, "id", action, {}, host)).rejects.toThrow(/client project/);
      source.cwd = "/personal";
      source.worktreeCwd = "/alias/app";
      host.isMono = () => true;
      await expect(handleAgentApp(source, "id", action, {}, host)).rejects.toThrow(/client project/);
    },
  );

  it("dispatches Runpod actions outside client projects and refuses unknown fields", async () => {
    const { source, host } = fixture();
    runpodAgent.handleRunpodAction.mockClear();
    expect(await handleAgentApp(source, "ok", "runpod.guide", {}, host)).toEqual({
      text: "guide",
    });
    expect(runpodAgent.handleRunpodAction).toHaveBeenCalledWith(
      "runpod.guide",
      {},
      runpodAgent.appRunpodDeps,
      source.id,
    );
    await handleAgentApp({ ...source, id: "mcp-123" }, "ok", "runpod.propose", {}, host);
    expect(runpodAgent.handleRunpodAction).toHaveBeenLastCalledWith(
      "runpod.propose", {}, runpodAgent.appRunpodDeps, undefined,
    );
    for (const [action, input] of [
      ["runpod.start", { setupId: "saved", gpuIndex: 1 }],
      ["runpod.start", { card: "old" }],
      ["runpod.propose", { setupId: "saved" }],
      ["runpod.extend", { run: "r", addMinutes: 60, limitUsd: 6 }],
    ] as const) {
      await handleAgentApp(source, "ok", action, input, host);
      expect(runpodAgent.handleRunpodAction).toHaveBeenLastCalledWith(action, input, runpodAgent.appRunpodDeps, source.id);
      expect(isFreshRead(action, false)).toBe(false);
      await expect(handleAgentApp(source, "bad", action, { ...input, chat: "other" }, host)).rejects.toThrow(/Unknown/);
    }
    expect(isFreshRead("runpod.status", false)).toBe(true);
    await expect(
      handleAgentApp(source, "bad", "runpod.gpus", { count: 1, extra: true }, host),
    ).rejects.toThrow("Unknown runpod.gpus fields: extra");
    await expect(
      handleAgentApp(source, "client", "runpod.guide", {}, { ...host, clientOnlyReason: "Client work only" }),
    ).rejects.toThrow("Runpod is unavailable in a client project.");
  });

  it.each([
    ["runpod.image", { prompt: "A wren", folder: "art" }, false],
    ["runpod.image.result", { job: "job" }, true],
    ["runpod.image.result", { job: "job", run: "pictures" }, true],
  ] as const)("uses the working folder and checks private projects for %s", async (action, input, fresh) => {
    const { source, host } = fixture();
    const dispatch = () => handleAgentApp(source, "id", action, input, host);
    for (const worktreeCwd of [undefined, featureWorktree.path]) {
      source.worktreeCwd = worktreeCwd;
      await dispatch();
      expect(runpodAgent.handleRunpodAction).toHaveBeenLastCalledWith(
        action, input, runpodAgent.appRunpodDeps, source.id, worktreeCwd ?? source.cwd,
      );
    }
    expect(isFreshRead(action, false)).toBe(fresh);
    expect(isFreshRead(action, true)).toBe(fresh);
    await handleAgentApp({ ...source, id: "mcp-123" }, "id", action, input, host);
    expect(runpodAgent.handleRunpodAction).toHaveBeenLastCalledWith(
      action, input, runpodAgent.appRunpodDeps, undefined, featureWorktree.path,
    );
    await handleAgentApp({ ...source, worktreeRemoved: true }, "id", action, input, host);
    expect(runpodAgent.handleRunpodAction).toHaveBeenLastCalledWith(
      action, input, runpodAgent.appRunpodDeps, source.id, undefined,
    );
    for (const field of ["chat", "root", "cwd", "project"]) {
      await expect(handleAgentApp(source, "bad", action, { ...input, [field]: "/other" }, host))
        .rejects.toThrow(/Unknown/);
    }
    host.policy = async () => ({ version: 1, clientFolders: [], projects: { [source.cwd]: { client: true } } });
    await expect(dispatch()).rejects.toThrow(/client project/);
  });

  it("offers Learn to ordinary sessions and Monos, without project overrides or invalid write IDs", async () => {
    const { source, host } = fixture();
    const call = () => handleAgentApp(source, "ok", "learn.status", {}, host);
    expect(await call()).toMatchObject({ folder: null, packs: [] });
    host.isMono = () => true;
    expect(await call()).toMatchObject({ folder: null, packs: [] });
    await expect(handleAgentApp(source, "id", "learn.status", { project: "/other" }, host))
      .rejects.toThrow(/project/);
    await expect(handleAgentApp(source, "bad/id", "learn.roadmap.save", {}, host))
      .rejects.toThrow(/request ID/i);
  });

  it.each(
    RUNTIME_MODES.flatMap((sourceMode) =>
      RUNTIME_MODES.map((targetMode) => [sourceMode, targetMode] as const),
    ),
  )(
    "keeps %s habit runs within their permissions when delegating to %s",
    async (sourceMode, targetMode) => {
      const { source, host } = fixture();
      source.runtimeMode = sourceMode;
      host.isHabitRun = (id) => id === source.id;
      host.monoOf = () => ({ id: "mono", projects: [source.cwd] });
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("codex", source.cwd),
        id: "other",
        runtimeMode: targetMode,
      });
      const start = handleAgentApp(
        source,
        "bounded-start",
        "sessions.start",
        {
          prompt: "Review this",
          runtimeMode: targetMode,
        },
        host,
      );
      const send = () =>
        handleAgentApp(
          source,
          "bounded-send",
          "sessions.send",
          {
            sessionId: "other",
            prompt: "Review this",
          },
          host,
        );
      if (
        RUNTIME_MODES.indexOf(targetMode) <= RUNTIME_MODES.indexOf(sourceMode)
      ) {
        await start;
        await send();
        expect(host.start).toHaveBeenCalledWith(
          expect.objectContaining({ runtimeMode: targetMode }),
          "app-lead-bounded-start",
        );
        expect(host.send).toHaveBeenCalledOnce();
      } else {
        await expect(start).rejects.toThrow("above");
        await expect(send()).rejects.toThrow("above");
        expect(host.start).not.toHaveBeenCalled();
        expect(host.send).not.toHaveBeenCalled();
      }
      const models = (await handleAgentApp(
        source,
        "allowed-models",
        "models.list",
        {},
        host,
      )) as {
        runtimeModes: { id: string }[];
      };
      expect(models.runtimeModes.map(({ id }) => id)).toEqual(
        RUNTIME_MODES.slice(0, RUNTIME_MODES.indexOf(sourceMode) + 1),
      );
    },
  );

  it.each([undefined, true, false])(
    "uses the Mono's sidebar preference for both submitted and draft sessions: %s",
    async (showStartedSessionsInSidebar) => {
      const { source, host } = fixture();
      host.isMono = () => true;
      host.monoOf = () => ({
        id: "mono",
        projects: [source.cwd],
        showStartedSessionsInSidebar,
      });
      for (const draft of [false, true]) {
        await handleAgentApp(source, `launch-${draft}`, "sessions.start", {
          prompt: "Review the project",
          draft,
          notifyOnComplete: false,
        }, host);
        const launch = vi.mocked(host.start).mock.calls.at(-1)![0];
        expect(launch.sidebarHidden).toBe(
          showStartedSessionsInSidebar === true ? undefined : true,
        );
      }
    },
  );

  it("keeps sessions a regular /operator thread starts in the sidebar", async () => {
    const { source, host } = fixture();
    await handleAgentApp(source, "operator-launch", "sessions.start", {
      prompt: "Write an article",
      notifyOnComplete: false,
    }, host);
    const launch = vi.mocked(host.start).mock.calls.at(-1)![0];
    expect(launch.sidebarHidden).toBeUndefined();
  });

  it("uses the owning Mono's preference when a habit starts a session", async () => {
    const { source, host } = fixture();
    host.isHabitRun = () => true;
    host.monoOf = () => ({
      id: "mono",
      projects: [source.cwd],
      showStartedSessionsInSidebar: false,
    });
    await handleAgentApp(source, "habit-launch", "sessions.start", {
      prompt: "Review the project",
      notifyOnComplete: false,
    }, host);
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ sidebarHidden: true }),
      "app-lead-habit-launch",
    );
  });

  it("files a Mono's sessions into a folder named after it", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.monoOf = () => ({
      id: "mono",
      projects: [source.cwd],
      showStartedSessionsInSidebar: true,
      folder: { name: "Captain Jack", color: "#5b8def" },
    });
    for (const request of ["first", "second"])
      await handleAgentApp(source, request, "sessions.start", {
        prompt: "Review the project",
        notifyOnComplete: false,
      }, host);
    expect(loadSessionFolders(source.cwd)).toEqual([
      expect.objectContaining({
        name: "Captain Jack",
        customColor: "#5b8def",
        sessionIds: ["app-lead-first", "app-lead-second"],
      }),
    ]);
  });

  it("leaves a hidden Mono session out of its folder", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.monoOf = () => ({
      id: "mono",
      projects: [source.cwd],
      showStartedSessionsInSidebar: false,
      folder: { name: "Captain Jack", color: "#5b8def" },
    });
    await handleAgentApp(source, "hidden", "sessions.start", {
      prompt: "Review the project",
      notifyOnComplete: false,
    }, host);
    expect(loadSessionFolders(source.cwd)).toEqual([]);
  });

  describe.each([
    ["sessions.stop", "stopped"],
    ["sessions.archive", "archived"],
    ["sessions.delete", "deleted"],
  ] as const)("%s", (action, resultField) => {
    it("manages a running session in the caller's project", async () => {
      const { source, host } = fixture();
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("codex", source.cwd),
        id: "other",
        busy: true,
      });
      expect(
        await handleAgentApp(
          source,
          "manage",
          action,
          { sessionId: "other" },
          host,
        ),
      ).toEqual({ sessionId: "other", [resultField]: true });
      if (action === "sessions.stop") {
        expect(host.stop).toHaveBeenCalledExactlyOnceWith("other");
        expect(host.remove).not.toHaveBeenCalled();
      } else {
        expect(host.remove).toHaveBeenCalledExactlyOnceWith(
          "other",
          action === "sessions.archive" ? "archive" : "delete",
        );
        expect(host.stop).not.toHaveBeenCalled();
      }
    });

    it("lets a Mono manage sessions in a selected assigned project", async () => {
      const { source, host } = fixture();
      source.cwd = "/home/user";
      host.isMono = (id) => id === source.id;
      host.monoOf = () => ({
        id: "mono",
        projects: ["/code/app", "/code/site"],
      });
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("codex", "/code/site"),
        id: "other",
      });
      expect(
        await handleAgentApp(
          source,
          "manage",
          action,
          {
            sessionId: "other",
            project: "site",
          },
          host,
        ),
      ).toEqual({ sessionId: "other", [resultField]: true });
      expect(host.sessions).toHaveBeenCalledWith("/code/site");
      await expect(
        handleAgentApp(
          source,
          "outside",
          action,
          {
            sessionId: "other",
            project: "/code/unassigned",
          },
          host,
        ),
      ).rejects.toThrow("Not one of your projects");
      await expect(
        handleAgentApp(
          source,
          "wrong-project",
          action,
          {
            sessionId: "other",
            project: "/code/app",
          },
          host,
        ),
      ).rejects.toThrow("not found in this project");
      expect(
        vi.mocked(host.stop).mock.calls.length +
          vi.mocked(host.remove).mock.calls.length,
      ).toBe(1);
    });

    it("rejects the caller, missing sessions and sessions outside the selected project", async () => {
      const { source, host } = fixture();
      await expect(
        handleAgentApp(source, "self", action, { sessionId: source.id }, host),
      ).rejects.toThrow("calling session");
      await expect(
        handleAgentApp(
          source,
          "missing",
          action,
          { sessionId: "missing" },
          host,
        ),
      ).rejects.toThrow("not found in this project");
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("codex", "/another-project"),
        id: "other",
      });
      await expect(
        handleAgentApp(source, "outside", action, { sessionId: "other" }, host),
      ).rejects.toThrow("not found in this project");
      expect(host.stop).not.toHaveBeenCalled();
      expect(host.remove).not.toHaveBeenCalled();
    });

    it("does not manage Mono chats, habit runs or orchestration workers", async () => {
      const { source, host } = fixture();
      host.isMono = () => true;
      await expect(
        handleAgentApp(source, "mono", action, { sessionId: "other" }, host),
      ).rejects.toThrow("Only regular project sessions");
      host.isMono = () => false;
      host.isHabitRun = () => true;
      await expect(
        handleAgentApp(source, "habit", action, { sessionId: "other" }, host),
      ).rejects.toThrow("Only regular project sessions");
      host.isHabitRun = () => false;
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("codex", source.cwd),
        id: "other",
        orchestrationLeadId: "orchestrator",
      });
      await expect(
        handleAgentApp(source, "worker", action, { sessionId: "other" }, host),
      ).rejects.toThrow("Only regular project sessions");
      expect(host.stop).not.toHaveBeenCalled();
      expect(host.remove).not.toHaveBeenCalled();
    });

    it("rejects invalid request IDs and unsupported fields before making changes", async () => {
      const { source, host } = fixture();
      await expect(
        handleAgentApp(source, "bad/id", action, { sessionId: "other" }, host),
      ).rejects.toThrow("Invalid request ID");
      await expect(
        handleAgentApp(
          source,
          "extra",
          action,
          {
            sessionId: "other",
            deleteWorktree: true,
          },
          host,
        ),
      ).rejects.toThrow("Unknown");
      expect(host.stop).not.toHaveBeenCalled();
      expect(host.remove).not.toHaveBeenCalled();
    });

    it("reports lifecycle failures instead of claiming success", async () => {
      const { source, host } = fixture();
      vi.mocked(host.stop).mockRejectedValue(new Error("operation failed"));
      vi.mocked(host.remove).mockRejectedValue(new Error("operation failed"));
      await expect(
        handleAgentApp(source, "failed", action, { sessionId: "other" }, host),
      ).rejects.toThrow("operation failed");
    });
  });

  it("allows session inspection in a Mono's projects when its chat lives at home", () => {
    const { source } = fixture();
    source.cwd = "/home/user";
    const projects = ["/code/app", "/code/site"];
    expect(canAccessAgentAppProject(source, "/code/app/", projects)).toBe(true);
    expect(canAccessAgentAppProject(source, "/code/site", projects)).toBe(true);
    expect(canAccessAgentAppProject(source, source.cwd, projects)).toBe(false);
    expect(canAccessAgentAppProject(source, "/code/other", projects)).toBe(
      false,
    );
    expect(canAccessAgentAppProject(source, "/code/app", [])).toBe(false);
    expect(canAccessAgentAppProject(source, source.cwd)).toBe(true);
    expect(canAccessAgentAppProject(source, "/code/app")).toBe(false);
  });

  it.each([undefined, true])("reports completion of Mono launches with notifyOnComplete=%s", async (notifyOnComplete) => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    expect(
      await handleAgentApp(
        source,
        "monitored",
        "sessions.start",
        {
          prompt: "Review the API",
          ...(notifyOnComplete === undefined ? {} : { notifyOnComplete }),
        },
        host,
      ),
    ).toMatchObject({
      id: "app-lead-monitored",
      submitted: true,
      notifyOnComplete: true,
    });
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ prompt: "Review the API" }),
      "app-lead-monitored",
      undefined,
      "lead",
    );
    const optedOut = await handleAgentApp(
      source,
      "ordinary",
      "sessions.start",
      { prompt: "Review", notifyOnComplete: false },
      host,
    );
    expect(optedOut).not.toHaveProperty("notifyOnComplete");
    expect(host.start).toHaveBeenLastCalledWith(
      expect.anything(),
      "app-lead-ordinary",
    );
  });

  it("starts an OpenCode chat only on a model that was asked for or picked", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("opencode");
    setHarnessModels("opencode", [{ harness: "opencode", id: "opencode:paid/first", name: "First" }]);
    try {
      const input = { prompt: "Review", harness: "opencode" };
      await expect(handleAgentApp(source, "no-pick", "sessions.start", input, host)).rejects.toThrow(/picked an OpenCode model/);
      await handleAgentApp(source, "asked", "sessions.start", { ...input, model: "opencode:paid/first" }, host);
      expect(host.start).toHaveBeenCalledOnce();
    } finally {
      availableHarnesses.delete("opencode");
      resetHarnessModelOverlays();
    }
  });

  it("does not monitor a Mono's unsent draft by default", async () => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    const result = await handleAgentApp(
      source,
      "draft",
      "sessions.start",
      { prompt: "Review the API", draft: true },
      host,
    );
    expect(result).toMatchObject({ submitted: false, draft: true });
    expect(result).not.toHaveProperty("notifyOnComplete");
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ draft: true }),
      "app-lead-draft",
    );
  });

  it.each([false, true])("leaves non-Mono launches unmonitored when habitRun=%s", async (habitRun) => {
    const { source, host } = fixture();
    host.isHabitRun = () => habitRun;
    const result = await handleAgentApp(
      source,
      "ordinary",
      "sessions.start",
      { prompt: "Review the API" },
      host,
    );
    expect(result).not.toHaveProperty("notifyOnComplete");
    expect(host.start).toHaveBeenCalledWith(
      expect.anything(),
      "app-lead-ordinary",
    );
  });

  it("reports completion of a sent follow-up to its calling Mono", async () => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    expect(
      await handleAgentApp(
        source,
        "monitored-send",
        "sessions.send",
        {
          sessionId: "other",
          prompt: "Fix the findings",
          notifyOnComplete: true,
        },
        host,
      ),
    ).toMatchObject({ submitted: true, notifyOnComplete: true });
    expect(host.send).toHaveBeenCalledWith(
      "other",
      "Fix the findings",
      "app-lead-monitored-send",
      "lead",
    );
  });

  it.each([
    { reveal: undefined },
    { reveal: true },
    { reveal: true, notifyOnComplete: true },
    { reveal: true, draft: true },
    { reveal: true, placement: "right", besideSessionId: "other" },
  ])("keeps Mono-launched sessions in the background for %j", async (options) => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    await handleAgentApp(
      source,
      "background",
      "sessions.start",
      { prompt: "Review the API", ...options },
      host,
    );
    expect(vi.mocked(host.start).mock.calls[0][0]).toMatchObject({
      prompt: "Review the API",
      reveal: false,
    });
  });

  it("starts an added agent as a worker, never as a lead or on a named login", async () => {
    const { source, host } = fixture();
    const harness = "acp-paper";
    availableHarnesses.add(harness);
    setAddedAgents([{ id: harness, name: "Paper", command: "paper", args: [], env: [] }]);
    const start = (input: object) =>
      handleAgentApp(source, "paper", "sessions.start", { prompt: "Review", harness, ...input }, host);
    try {
      await expect(start({ role: "worker" })).resolves.toMatchObject({ submitted: true });
      expect(host.start).toHaveBeenCalledWith(expect.objectContaining({ harness }), "app-lead-paper");
      await expect(start({ role: "lead" })).rejects.toThrow("Paper can't lead other agents");
      await expect(start({ role: "worker", account: "other" })).rejects.toThrow("does not support provider accounts");
    } finally {
      setAddedAgents([]);
      availableHarnesses.delete(harness);
    }
  });

  it("reports completion by default through split placement", async () => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    await handleAgentApp(
      source,
      "monitored-split",
      "sessions.start",
      {
        prompt: "Review",
        placement: "right",
      },
      host,
    );
    expect(host.start).toHaveBeenCalledWith(
      expect.anything(),
      "app-lead-monitored-split",
      {
        direction: "right",
        besideSessionId: "lead",
      },
      "lead",
    );
  });

  it.each(["sessions.start", "sessions.send"])(
    "validates completion notification options for %s before submission",
    async (action) => {
      const { source, host } = fixture();
      const input = {
        prompt: "Review",
        ...(action === "sessions.send" ? { sessionId: "other" } : {}),
      };
      await expect(
        handleAgentApp(
          source,
          "wrong-type",
          action,
          { ...input, notifyOnComplete: "yes" },
          host,
        ),
      ).rejects.toThrow("must be a boolean");
      await expect(
        handleAgentApp(
          source,
          "not-mono",
          action,
          { ...input, notifyOnComplete: true },
          host,
        ),
      ).rejects.toThrow("only available in a Mono");
      expect(host.start).not.toHaveBeenCalled();
      expect(host.send).not.toHaveBeenCalled();
      await handleAgentApp(
        source,
        "disabled",
        action,
        { ...input, notifyOnComplete: false },
        host,
      );
    },
  );

  it("rejects completion reports for an unsent draft", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    await expect(
      handleAgentApp(
        source,
        "draft-notify",
        "sessions.start",
        {
          prompt: "Review",
          draft: true,
          notifyOnComplete: true,
        },
        host,
      ),
    ).rejects.toThrow("unsent draft");
    expect(host.start).not.toHaveBeenCalled();
  });

  it("lets a Mono page its own chat without requiring a project", async () => {
    const { source, host } = fixture();
    host.isMono = (id) => id === source.id;
    host.readConversation = vi.fn(async () => ({ sessionId: source.id, title: "Mono", busy: false, hasDraft: false, turns: [], nextBefore: "older" }));
    const options = { before: "cursor", limit: 3, maxChars: 1200 };
    expect(await handleAgentApp(source, "own-chat", "sessions.read", { sessionId: source.id, ...options }, host)).toMatchObject({ nextBefore: "older" });
    expect(host.readConversation).toHaveBeenCalledWith(source, options);
    expect(host.sessions).not.toHaveBeenCalled();
  });

  it("reads a listed project session in bounded pages", async () => {
    const { source, host } = fixture();
    const result = await handleAgentApp(
      source,
      "read-1",
      "sessions.read",
      { sessionId: "other" },
      host,
    );
    expect(result).toMatchObject({ sessionId: "other", turns: [] });
    await expect(
      handleAgentApp(
        source,
        "read-2",
        "sessions.read",
        { sessionId: "missing" },
        host,
      ),
    ).rejects.toThrow("Session was not found");
  });

  it("sends a follow-up only to a listed idle session", async () => {
    const { source, host } = fixture();
    expect(
      await handleAgentApp(
        source,
        "send-1",
        "sessions.send",
        { sessionId: "other", prompt: "Continue the review" },
        host,
      ),
    ).toMatchObject({ sessionId: "other", submitted: true });
    expect(host.send).toHaveBeenCalledWith(
      "other",
      "Continue the review",
      "app-lead-send-1",
    );
    await expect(
      handleAgentApp(
        source,
        "send-2",
        "sessions.send",
        { sessionId: "lead", prompt: "loop" },
        host,
      ),
    ).rejects.toThrow("current conversation");
    await expect(
      handleAgentApp(
        source,
        "send-3",
        "sessions.send",
        { sessionId: "missing", prompt: "hello" },
        host,
      ),
    ).rejects.toThrow("Session was not found");
    expect(host.send).toHaveBeenCalledTimes(1);
  });

  it("saves an unsent draft in another listed project session", async () => {
    const { source, host } = fixture();
    expect(
      await handleAgentApp(
        source,
        "draft-1",
        "sessions.draft",
        { sessionId: "other", prompt: "Review this idea later" },
        host,
      ),
    ).toMatchObject({ sessionId: "other", saved: true, draft: true });
    expect(host.draft).toHaveBeenCalledWith(
      "other",
      "Review this idea later",
      "app-lead-draft-1",
    );
    await expect(
      handleAgentApp(
        source,
        "draft-2",
        "sessions.draft",
        { sessionId: "lead", prompt: "Not here" },
        host,
      ),
    ).rejects.toThrow("composer");
    await expect(
      handleAgentApp(
        source,
        "draft-3",
        "sessions.draft",
        { sessionId: "missing", prompt: "Not there" },
        host,
      ),
    ).rejects.toThrow("Session was not found");
    expect(host.draft).toHaveBeenCalledTimes(1);
  });

  it("does not let app-supplied prompts enable Operator in another session", async () => {
    const { source, host } = fixture();
    for (const action of [
      "sessions.send",
      "sessions.draft",
      "sessions.start",
    ]) {
      for (const prompt of [
        "/operator list notes",
        "/mono list notes",
        "  /MONOCODE list notes",
      ]) {
        await expect(
          handleAgentApp(
            source,
            "blocked",
            action,
            action === "sessions.start"
              ? { prompt }
              : { sessionId: "other", prompt },
            host,
          ),
        ).rejects.toThrow("cannot enable /operator");
      }
    }
    expect(host.send).not.toHaveBeenCalled();
    expect(host.draft).not.toHaveBeenCalled();
    expect(host.start).not.toHaveBeenCalled();

    await handleAgentApp(
      source,
      "ordinary",
      "sessions.send",
      { sessionId: "other", prompt: "Explain the /operator command" },
      host,
    );
    expect(host.send).toHaveBeenCalledOnce();
  });

  it("starts a submitted tab with explicit model, effort, permissions and workspace", async () => {
    const { source, host } = fixture();
    const result = await handleAgentApp(
      source,
      "request-1",
      "sessions.start",
      {
        prompt: "Inspect the API",
        model: "codex:test",
        effort: "high",
        runtimeMode: "auto-accept-edits",
        workspaceMode: "worktree",
        reveal: true,
      },
      host,
    );
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({
        prompt: "Inspect the API",
        cwd: "/tmp/project",
        model: "codex:test",
        modelSettings: { effort: "high" },
        runtimeMode: "auto-accept-edits",
        workspaceMode: "worktree",
        reveal: true,
      }),
      "app-lead-request-1",
    );
    expect(result).toMatchObject({ id: "app-lead-request-1", submitted: true });
  });

  it("lists project worktrees and starts on a selected existing checkout", async () => {
    const { source, host } = fixture();
    source.worktreeCwd = "/tmp/project-worktrees/other";
    const listed = await handleAgentApp(
      source,
      "list",
      "worktrees.list",
      {},
      host,
    );
    expect((listed as { worktrees: Worktree[] }).worktrees[0]).toMatchObject({
      branch: "feature",
    });
    expect(host.worktrees).toHaveBeenCalledWith(source.cwd);

    await handleAgentApp(
      source,
      "feature",
      "sessions.start",
      {
        prompt: "Review feature",
        worktreeCwd: featureWorktree.path,
      },
      host,
    );
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ worktreeCwd: featureWorktree.path }),
      "app-lead-feature",
    );
    await handleAgentApp(
      source,
      "main",
      "sessions.start",
      {
        prompt: "Review main",
        worktreeCwd: source.cwd,
      },
      host,
    );
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ worktreeCwd: undefined }),
      "app-lead-main",
    );
  });

  it("rejects unavailable or conflicting worktree choices before launching", async () => {
    const { source, host } = fixture();
    for (const input of [
      { prompt: "A", worktreeCwd: "/tmp/other-repo" },
      {
        prompt: "A",
        workspaceMode: "worktree",
        worktreeCwd: featureWorktree.path,
      },
      { prompt: "A", worktreeBase: "main", worktreeCwd: featureWorktree.path },
    ]) {
      await expect(
        handleAgentApp(source, "invalid", "sessions.start", input, host),
      ).rejects.toThrow();
    }
    vi.mocked(host.worktrees).mockResolvedValueOnce({
      worktrees: [{ ...featureWorktree, missing: true }],
      defaultRoot: "/tmp/project-worktrees",
    });
    await expect(
      handleAgentApp(
        source,
        "missing",
        "sessions.start",
        { prompt: "A", worktreeCwd: featureWorktree.path },
        host,
      ),
    ).rejects.toThrow("unavailable in this project");
    expect(host.start).not.toHaveBeenCalled();
  });

  it.each([
    ["/tmp/project", "/tmp/project-worktrees/source"],
    ["/tmp/other", undefined],
  ])("inherits a worktree only when launching in the source project: %s", async (project, expectedWorktree) => {
    const { source, host } = fixture();
    source.worktreeCwd = "/tmp/project-worktrees/source";
    host.isMono = () => true;
    host.monoOf = () => ({ id: "mono", projects: [source.cwd, "/tmp/other"] });
    await handleAgentApp(source, "launch", "sessions.start", {
      prompt: "Review the project",
      project,
      notifyOnComplete: false,
    }, host);
    const launch = vi.mocked(host.start).mock.calls[0][0];
    expect(launch.cwd).toBe(project);
    expect(launch.worktreeCwd).toBe(expectedWorktree);
  });

  it("validates an explicit worktree in the Mono's selected project", async () => {
    const { source, host } = fixture();
    source.worktreeCwd = "/tmp/project-worktrees/source";
    host.isMono = () => true;
    host.monoOf = () => ({ id: "mono", projects: [source.cwd, "/tmp/other"] });
    const chosen = "/tmp/other-worktrees/feature";
    vi.mocked(host.worktrees).mockResolvedValue({
      worktrees: [{ ...featureWorktree, path: chosen }],
      defaultRoot: "/tmp/other-worktrees",
    });
    await handleAgentApp(source, "launch", "sessions.start", {
      prompt: "Review the feature",
      project: "/tmp/other",
      worktreeCwd: chosen,
      notifyOnComplete: false,
    }, host);
    expect(host.worktrees).toHaveBeenCalledWith("/tmp/other");
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ cwd: "/tmp/other", worktreeCwd: chosen }),
      "app-lead-launch",
    );
  });

  it("creates a worktree on a named new or existing branch", async () => {
    const { source, host } = fixture();
    expect(
      await handleAgentApp(
        source,
        "new",
        "worktrees.create",
        {
          branch: "feature",
          base: "origin/main",
        },
        host,
      ),
    ).toMatchObject({ path: featureWorktree.path });
    expect(host.createWorktree).toHaveBeenCalledWith(
      source.cwd,
      "feature",
      "origin/main",
      false,
    );
    await handleAgentApp(
      source,
      "existing",
      "worktrees.create",
      {
        branch: "feature",
        existing: true,
      },
      host,
    );
    expect(host.createWorktree).toHaveBeenLastCalledWith(
      source.cwd,
      "feature",
      "HEAD",
      true,
    );
    await expect(
      handleAgentApp(
        source,
        "bad",
        "worktrees.create",
        {
          branch: "feature",
          base: "main",
          existing: true,
        },
        host,
      ),
    ).rejects.toThrow("base cannot be set");
    expect(host.createWorktree).toHaveBeenCalledTimes(2);
  });

  it("starts a pane beside the caller or another session in either direction", async () => {
    const { source, host } = fixture();
    await handleAgentApp(
      source,
      "right",
      "sessions.start",
      { prompt: "Inspect the API", placement: "right", draft: true },
      host,
    );
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ draft: true }),
      "app-lead-right",
      { direction: "right", besideSessionId: "lead" },
    );
    await handleAgentApp(
      source,
      "down",
      "sessions.start",
      {
        prompt: "Review the UI",
        placement: "down",
        besideSessionId: "app-lead-right",
      },
      host,
    );
    expect(host.start).toHaveBeenLastCalledWith(
      expect.anything(),
      "app-lead-down",
      { direction: "down", besideSessionId: "app-lead-right" },
    );
  });

  it("rejects invalid pane placement before starting", async () => {
    const { source, host } = fixture();
    for (const input of [
      { prompt: "A", placement: "left" },
      { prompt: "A", besideSessionId: "other" },
      { prompt: "A", placement: "down", besideSessionId: 42 },
    ]) {
      await expect(
        handleAgentApp(source, "invalid", "sessions.start", input, host),
      ).rejects.toThrow();
    }
    expect(host.start).not.toHaveBeenCalled();
  });

  it("inherits the caller's permission mode unless start overrides it", async () => {
    const { source, host } = fixture();
    source.runtimeMode = "auto";
    await handleAgentApp(
      source,
      "inherited-mode",
      "sessions.start",
      { prompt: "Review this" },
      host,
    );
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtimeMode: "auto" }),
      "app-lead-inherited-mode",
    );
    await handleAgentApp(
      source,
      "explicit-mode",
      "sessions.start",
      { prompt: "Review this", runtimeMode: "full-access" },
      host,
    );
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({ runtimeMode: "full-access" }),
      "app-lead-explicit-mode",
    );
  });

  it("starts a session at Auto when the caller is a Mono on guarded full access", async () => {
    const { source, host } = fixture();
    source.runtimeMode = "full-access";
    setDangerGuard((id) => id === source.id);
    try {
      for (const input of [
        { prompt: "Review this" },
        { prompt: "Review this", runtimeMode: "full-access" },
      ]) {
        await handleAgentApp(source, `guarded-${Object.keys(input).length}`, "sessions.start", input, host);
        expect(host.start).toHaveBeenLastCalledWith(
          expect.objectContaining({ runtimeMode: "auto" }),
          expect.any(String),
        );
      }
      await handleAgentApp(source, "guarded-lower", "sessions.start", { prompt: "Look", runtimeMode: "supervised" }, host);
      expect(host.start).toHaveBeenLastCalledWith(
        expect.objectContaining({ runtimeMode: "supervised" }),
        expect.any(String),
      );
    } finally {
      setDangerGuard(() => false);
    }
  });

  it("starts with an unsent draft and can immediately move the new session into a folder", async () => {
    const { source, host } = fixture();
    const result = (await handleAgentApp(
      source,
      "draft-launch",
      "sessions.start",
      {
        prompt: "Test prompt",
        model: "codex:test",
        draft: true,
      },
      host,
    )) as { id: string; submitted: boolean; draft: boolean };
    expect(result).toMatchObject({
      id: "app-lead-draft-launch",
      submitted: false,
      draft: true,
    });
    expect(host.start).toHaveBeenCalledWith(
      expect.objectContaining({ prompt: "Test prompt", draft: true }),
      result.id,
    );
    host.sessions = vi.fn(async () => [
      {
        id: result.id,
        title: "Test prompt",
        harness: "codex",
        model: "codex:test",
        busy: false,
        hasDraft: true,
      },
    ]);
    const moved = await handleAgentApp(
      source,
      "folder",
      "folders.move",
      { sessionId: result.id, newFolderName: "test" },
      host,
    );
    expect(moved).toMatchObject({ sessionId: result.id, folderName: "test" });
  });

  it("rejects invalid model settings before starting a session", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(
        source,
        "bad",
        "sessions.start",
        {
          prompt: "Hello",
          effort: "ultra",
        },
        host,
      ),
    ).rejects.toThrow("Invalid model setting effort");
    expect(host.start).not.toHaveBeenCalled();
    await expect(
      handleAgentApp(
        source,
        "bad-draft",
        "sessions.start",
        { prompt: "Hello", draft: "true" },
        host,
      ),
    ).rejects.toThrow("draft must be a boolean");
    await expect(
      handleAgentApp(source, "unexpected", "toString", {}, host),
    ).rejects.toThrow("Unknown app action");
  });

  it("moves an existing project session into a sidebar folder", async () => {
    const { source, host } = fixture();
    saveSessionFolders(source.cwd, [
      {
        id: "folder-1",
        name: "Research",
        sessionIds: ["lead"],
        collapsed: false,
      },
    ]);
    expect(
      await handleAgentApp(
        source,
        "move",
        "folders.move",
        {
          sessionId: "other",
          folderId: "folder-1",
        },
        host,
      ),
    ).toMatchObject({ folderId: "folder-1", sessionId: "other" });
    expect(loadSessionFolders(source.cwd)[0]?.sessionIds).toEqual([
      "lead",
      "other",
    ]);
  });

  it("creates a folder during a move and rejects unknown sessions", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(
        source,
        "bad-move",
        "folders.move",
        {
          sessionId: "missing",
          newFolderName: "Research",
        },
        host,
      ),
    ).rejects.toThrow("Session was not found");
    const moved = (await handleAgentApp(
      source,
      "new-folder",
      "folders.move",
      {
        sessionId: "other",
        newFolderName: "Research",
      },
      host,
    )) as { folderId: string; folderName: string };
    expect(moved.folderName).toBe("Research");
    expect(loadSessionFolders(source.cwd)[0]).toMatchObject({
      id: moved.folderId,
      sessionIds: ["other"],
    });
  });

  it("lists short note previews and reads one full note on request", async () => {
    const { source, host } = fixture();
    const listed = (await handleAgentApp(
      source,
      "list",
      "notes.list",
      {},
      host,
    )) as {
      notes: Array<{ preview: string; body?: string }>;
    };
    expect(listed.notes[0]?.preview).toBe(
      "First paragraph.\n\nSecond paragraph.",
    );
    expect(listed.notes[0]).not.toHaveProperty("body");
    expect(notePreview("A".repeat(500))).toHaveLength(400);
    expect(
      await handleAgentApp(source, "read", "notes.read", { id: "n1" }, host),
    ).toMatchObject({ body: note.body });
  });

  it("creates a note with source metadata and reuses the same request ID safely", async () => {
    const { source, host } = fixture();
    let created: Note | null = null;
    host.note = vi.fn(async (id) => (id === created?.id ? created : null));
    host.saveNote = vi.fn(async (input) => {
      created = { ...note, ...input };
      return created;
    });
    const input = { body: "# Work plan\n\nNext steps", tags: ["#Work"] };
    const saved = await handleAgentApp(
      source,
      "create-1",
      "notes.write",
      input,
      host,
    );
    expect(saved).toMatchObject({
      id: "app-lead-create-1",
      title: "Work plan",
      body: input.body,
      tags: ["work"],
      sourceSessionId: source.id,
      sourceCwd: source.cwd,
    });
    expect(
      await handleAgentApp(source, "create-1", "notes.write", input, host),
    ).toEqual(saved);
    expect(host.saveNote).toHaveBeenCalledTimes(1);
    await expect(
      handleAgentApp(
        source,
        "create-1",
        "notes.write",
        {
          body: "Different body",
        },
        host,
      ),
    ).rejects.toThrow("Request ID was already used");
  });

  it("saves artifacts separately, returns metadata, and attaches one reference on retries", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    let created: Artifact | null = null;
    host.artifact = vi.fn(async (id) => (id === created?.id ? created : null));
    host.saveArtifact = vi.fn(async (input) => {
      created = { ...artifact, ...input };
      return created;
    });
    host.postArtifact = vi.fn();
    const input = {
      kind: "document",
      title: "PR review",
      body: "# PR review\n\nFull report",
      summary: "Merge queue and blockers",
    };
    const result = await handleAgentApp(
      source,
      "report-1",
      "artifacts.write",
      input,
      host,
    );
    expect(result).toEqual({
      id: "artifact-lead-report-1",
      kind: "document",
      title: input.title,
      summary: input.summary,
      saved: true,
      attached: true,
    });
    expect(result).not.toHaveProperty("body");
    expect(host.saveNote).not.toHaveBeenCalled();
    expect(host.saveArtifact).toHaveBeenCalledWith(
      expect.objectContaining({
        sourceSessionId: source.id,
        body: input.body,
        kind: "document",
      }),
    );
    expect(
      await handleAgentApp(source, "report-1", "artifacts.write", input, host),
    ).toEqual(result);
    expect(host.saveArtifact).toHaveBeenCalledTimes(1);
    await expect(
      handleAgentApp(
        source,
        "report-1",
        "artifacts.write",
        { ...input, body: "Different" },
        host,
      ),
    ).rejects.toThrow("Request ID was already used");
    expect(host.postArtifact).toHaveBeenCalledWith(source.id, {
      id: "artifact-lead-report-1",
      kind: "document",
      title: input.title,
      summary: input.summary,
    });
  });

  it("revises a document without changing omitted fields and refuses note IDs", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.artifact = vi.fn(async (id) =>
      id === "artifact-1" ? { ...artifact, id } : null,
    );
    host.saveArtifact = vi.fn(async (input) => ({ ...artifact, ...input }));
    host.postArtifact = vi.fn();
    await handleAgentApp(
      source,
      "edit",
      "artifacts.write",
      { id: "artifact-1", body: "Revised" },
      host,
    );
    expect(host.saveArtifact).toHaveBeenCalledWith({
      id: "artifact-1",
      title: note.title,
      body: "Revised",
      kind: "document",
    });
    await expect(
      handleAgentApp(
        source,
        "bad",
        "artifacts.write",
        { id: note.id, body: "Oops" },
        host,
      ),
    ).rejects.toThrow("Artifact was not found");
    expect(host.saveNote).not.toHaveBeenCalled();
  });

  it("allows habit artifacts and recovers an attachment failure without saving twice", async () => {
    const { source, host } = fixture();
    host.isHabitRun = () => true;
    let created: Artifact | null = null;
    host.artifact = vi.fn(async () => created);
    host.saveArtifact = vi.fn(async (input) => {
      created = { ...artifact, ...input };
      return created;
    });
    host.postArtifact = vi
      .fn()
      .mockRejectedValueOnce(new Error("Attachment failed"))
      .mockResolvedValue(undefined);
    const input = { body: "# Habit report\n\nDetails" };
    await expect(
      handleAgentApp(source, "report", "artifacts.write", input, host),
    ).rejects.toThrow("Attachment failed");
    await expect(
      handleAgentApp(source, "report", "artifacts.write", input, host),
    ).resolves.toMatchObject({ attached: true });
    expect(host.saveArtifact).toHaveBeenCalledTimes(1);
  });

  it("restricts artifact actions to Monos and lists only document metadata", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(
        source,
        "report",
        "artifacts.write",
        { body: "Report" },
        host,
      ),
    ).rejects.toThrow("Only a Mono");
    host.isMono = () => true;
    host.artifact = vi.fn(async () => artifact);
    host.artifacts = vi.fn(async () => [{ ...artifact, id: "artifact-1" }]);
    const result = await handleAgentApp(
      source,
      "list",
      "artifacts.list",
      {},
      host,
    );
    expect(result).toEqual({
      total: 1,
      offset: 0,
      artifacts: [
        {
          id: "artifact-1",
          kind: "document",
          title: artifact.title,
          updatedAt: 2,
        },
      ],
    });
    expect(host.notes).not.toHaveBeenCalled();
    await expect(
      handleAgentApp(
        source,
        "list-bad",
        "artifacts.list",
        { limit: 101 },
        host,
      ),
    ).rejects.toThrow("limit");
    await expect(
      handleAgentApp(
        source,
        "read",
        "artifacts.read",
        { id: "artifact-1" },
        host,
      ),
    ).resolves.toMatchObject({ body: note.body });
  });

  it("saves an html visual with its kind and posts it to the reply", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.artifact = vi.fn(async () => null);
    host.saveArtifact = vi.fn(async (artifact) => ({
      ...artifact,
      createdAt: 1,
      updatedAt: 1,
    }));
    host.postArtifact = vi.fn();
    await expect(
      handleAgentApp(
        source,
        "visual",
        "artifacts.write",
        { kind: "html", title: "Build times", body: "<div>chart</div>" },
        host,
      ),
    ).resolves.toMatchObject({ kind: "html", title: "Build times" });
    expect(host.saveArtifact).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "html", body: "<div>chart</div>" }),
    );
    expect(host.postArtifact).toHaveBeenCalledWith(
      source.id,
      expect.objectContaining({ kind: "html" }),
    );
  });

  it("rejects unsupported artifact kinds before saving or posting a card", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.artifact = vi.fn(async () => null);
    host.artifacts = vi.fn(async () => []);
    host.saveArtifact = vi.fn();
    host.postArtifact = vi.fn();
    for (const kind of ["code", "preview", "note", null]) {
      await expect(
        handleAgentApp(
          source,
          "bad",
          "artifacts.write",
          {
            kind,
            body: "Content",
          },
          host,
        ),
      ).rejects.toThrow("Unsupported artifact kind");
    }
    await expect(
      handleAgentApp(
        source,
        "bad",
        "artifacts.list",
        {
          kind: "code",
        },
        host,
      ),
    ).rejects.toThrow("Unsupported artifact kind");
    expect(host.saveArtifact).not.toHaveBeenCalled();
    expect(host.postArtifact).not.toHaveBeenCalled();
  });

  it("edits only supplied note fields and refuses missing or malformed notes", async () => {
    const { source, host } = fixture();
    const changed = await handleAgentApp(
      source,
      "edit-1",
      "notes.write",
      {
        id: "n1",
        body: "Updated body",
      },
      host,
    );
    expect(changed).toMatchObject({
      id: "n1",
      title: note.title,
      body: "Updated body",
      tags: note.tags,
    });
    expect(host.saveNote).toHaveBeenCalledWith({
      id: "n1",
      title: note.title,
      body: "Updated body",
      tags: note.tags,
    });
    await expect(
      handleAgentApp(
        source,
        "edit-2",
        "notes.write",
        {
          id: "missing",
          body: "x",
        },
        host,
      ),
    ).rejects.toThrow("Note was not found");
    await expect(
      handleAgentApp(
        source,
        "edit-3",
        "notes.write",
        {
          id: "n1",
        },
        host,
      ),
    ).rejects.toThrow("Supply title, body or tags");
    await expect(
      handleAgentApp(
        source,
        "edit-4",
        "notes.write",
        {
          id: "n1",
          tags: "work",
        },
        host,
      ),
    ).rejects.toThrow("tags must be an array");
    await expect(
      handleAgentApp(
        source,
        "create-2",
        "notes.write",
        {
          title: "Empty",
        },
        host,
      ),
    ).rejects.toThrow("body is required");
  });

  it("lists usage, account resets and one note per burn or reserve harness", async () => {
    const { source, host } = fixture();
    const resetsAt = Date.now() + 14 * 3_600_000;
    const long = { usedPercent: 57, resetsAt, windowMinutes: 10_080 };
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "claude:default": long, "codex:default": long }));
    host.policy = async () => ({
      version: 1, clientFolders: [], projects: {},
      routing: { burn: { enabled: true, hours: 36, minLeft: 10 }, pace: true, reserve: { codex: { keep: 50 } } },
    });
    const listed = await handleAgentApp(source, "usage", "models.list", {}, host);
    expect(listed).toMatchObject({
      routing: {
        settings: { reserve: { codex: { keep: 50 } } },
        notes: [expect.stringContaining("Claude first"), expect.stringContaining("kept in reserve")],
      },
      harnesses: expect.arrayContaining([
        expect.objectContaining({
          id: "claude", routing: expect.objectContaining({ state: "burn", left: 43, resetsAt, pace: 2 }),
          accounts: [expect.objectContaining({ id: "default", burn: true, resetsAt })],
        }),
        expect.objectContaining({ id: "codex", routing: expect.objectContaining({ state: "reserve" }) }),
        expect.objectContaining({ id: "cursor", routing: { state: "unknown" } }),
      ]),
    });
  });

  it("reports the same sign-ins and private health rows in the window and background engine", async () => {
    const { recheckHealth, muteIssue } = await import("../../accountHealth/model/healthStore");
    const { buildQuotaSnapshot } = await import("../../providers/model/harnessQuotaWriter");
    const { parseQuotaSnapshot, snapshotRouting } = await import("../../providers/model/harnessQuotaSnapshot");
    const { source, host } = fixture();
    const end = Date.now() + 3_600_000;
    saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": { email: "same@example.org", signInEndsAt: end },
      "claude:work": { email: "same@example.org" }, "codex:default": { signedOut: true },
    }));
    // Before the first check the window has nothing to say, so it must not say "no issues".
    expect(await handleAgentApp(source, "health", "models.list", {}, host)).not.toHaveProperty("health");
    await recheckHealth();
    muteIssue("signedOut:codex:default", true);
    const snapshot = parseQuotaSnapshot(JSON.stringify(buildQuotaSnapshot()));
    const check = async () => {
      const listed = await handleAgentApp(source, "health", "models.list", {}, host);
      expect(listed).toMatchObject({
        health: snapshot?.health,
        harnesses: expect.arrayContaining([
          expect.objectContaining({ id: "codex", accounts: [expect.objectContaining({ signIn: "out" })] }),
          expect.objectContaining({ id: "claude", accounts: [
            expect.objectContaining({ signIn: "in", signInEndsAt: end }), expect.objectContaining({ signIn: "in" }),
          ] }),
        ]),
      });
      expect(JSON.stringify(listed)).not.toContain("same@example.org");
    };
    expect(snapshot?.health?.[0]).toMatchObject({ id: "signedOut:codex:default", muted: true });
    await check();
    host.modelUsage = () => ({ routing: snapshotRouting(snapshot, Date.now()) });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, "{}");
    await recheckHealth();
    await check();
  });

  it("scores models.list on the asking session's login when Auto account is off", async () => {
    const { source, host } = fixture();
    saveProviderAccount({ id: "account-work-1", provider: "claude", label: "work" });
    setAutoAccount("claude", false);
    const hour = 3_600_000;
    const long = (hours: number) => ({ usedPercent: 57, resetsAt: Date.now() + hours * hour, windowMinutes: 10_080 });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": long(100), "claude:account-work-1": long(14),
    }));
    const state = async (providerAccountId?: string) => {
      const asking = { ...source, harness: "claude" as const, providerAccountId };
      const listed = await handleAgentApp(asking, "usage", "models.list", {}, host) as {
        harnesses: { id: string; routing: { state: string } }[];
      };
      return listed.harnesses.find((h) => h.id === "claude")?.routing.state;
    };
    // The project's login resets in four days; the asking session's own login resets tonight.
    expect(await state()).toBe("normal");
    expect(await state("account-work-1")).toBe("burn");
  });

  it("lists configured accounts in models.list and targets them in sessions.start", async () => {
    const { source, host } = fixture();
    saveProviderAccount({
      id: "account-codex-plus",
      provider: "codex",
      label: "Plus",
    });
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({
        "codex:default": { plan: "Pro Lite", email: "main@example.com", headroom: 50 },
        "codex:account-codex-plus": { plan: "Free", email: "plus@example.com", headroom: 90 },
      }),
    );

    const listed = (await handleAgentApp(
      source,
      "models-1",
      "models.list",
      {},
      host,
    )) as {
      harnesses: Array<{
        id: string;
        accounts?: Array<{ id: string; label: string; isDefault: boolean; plan?: string; signIn: string; headroom?: number }>;
      }>;
    };
    const codex = listed.harnesses.find((entry) => entry.id === "codex");
    expect(codex?.accounts).toEqual([
      {
        id: "default",
        label: "Default account",
        isDefault: true,
        plan: "Pro Lite",
        signIn: "in",
        headroom: 50,
      },
      {
        id: "account-codex-plus",
        label: "Plus",
        isDefault: false,
        plan: "Free",
        signIn: "in",
        headroom: 90,
      },
    ]);

    // Default role on Auto picks the worker (lowest plan with room)
    const workerStart = (await handleAgentApp(
      source,
      "start-auto",
      "sessions.start",
      { prompt: "Do worker task" },
      host,
    )) as { account?: string; accountPick?: { chip: string } };
    expect(workerStart.account).toBe("account-codex-plus");
    expect(workerStart.accountPick?.chip).toBe("Free · worker");
    expect(host.start).toHaveBeenLastCalledWith(
      expect.objectContaining({
        sessionPatch: expect.objectContaining({
          providerAccountId: "account-codex-plus",
        }),
      }),
      "app-lead-start-auto",
    );

    // Explicit account by label or "main" pins providerAccountId directly
    const pinned = (await handleAgentApp(
      source,
      "start-main",
      "sessions.start",
      { prompt: "Use main", account: "main" },
      host,
    )) as { account?: string; accountPick?: unknown };
    expect(pinned.account).toBe("default");
    expect(pinned.accountPick).toBeUndefined();

    // "other" excludes source's current account
    source.providerAccountId = "default";
    const other = (await handleAgentApp(
      source,
      "start-other",
      "sessions.start",
      { prompt: "Use other", account: "other" },
      host,
    )) as { account?: string };
    expect(other.account).toBe("account-codex-plus");

    // Rejects invalid role and unknown account
    await expect(
      handleAgentApp(
        source,
        "bad-role",
        "sessions.start",
        { prompt: "x", role: "boss" },
        host,
      ),
    ).rejects.toThrow("role must be lead or worker");

    await expect(
      handleAgentApp(
        source,
        "bad-acct",
        "sessions.start",
        { prompt: "x", account: "nope" },
        host,
      ),
    ).rejects.toThrow('Unknown codex account "nope"');
  });

  it("allows non-Mono actions by default without /operator", async () => {
    const { source, host } = fixture();

    await expect(
      handleAgentApp(source, "m1", "models.list", {}, host),
    ).resolves.toMatchObject({ harnesses: expect.any(Array) });

    await expect(
      handleAgentApp(
        source,
        "s1",
        "sessions.start",
        { prompt: "Run in tab" },
        host,
      ),
    ).resolves.toMatchObject({ id: "app-lead-s1", submitted: true });

    source.runtimeMode = "auto-accept-edits";
    await expect(
      handleAgentApp(
        source,
        "s-esc",
        "sessions.start",
        { prompt: "Escalate", runtimeMode: "full-access" },
        host,
      ),
    ).resolves.toMatchObject({ id: "app-lead-s-esc", submitted: true });

    await expect(
      handleAgentApp(
        source,
        "s-same",
        "sessions.start",
        { prompt: "Same or lower", runtimeMode: "supervised" },
        host,
      ),
    ).resolves.toMatchObject({ id: "app-lead-s-same", submitted: true });

    for (const allowed of [
      ["sessions.list", {}],
      ["sessions.read", { sessionId: "other" }],
      ["sessions.send", { sessionId: "other", prompt: "hi" }],
      ["sessions.delete", { sessionId: "other" }],
      ["worktrees.list", {}],
      ["notes.list", {}],
    ] as const) {
      await expect(
        handleAgentApp(
          source,
          `allowed-${allowed[0].replaceAll(".", "-")}`,
          allowed[0],
          { ...allowed[1] },
          host,
        ),
      ).resolves.toBeDefined();
    }
  });

  it("filters sessions.list with workingOnly to busy or working sessions", async () => {
    const { source, host } = fixture();
    const entry = (id: string, flags: { busy?: boolean; working?: boolean }) => ({
      id,
      title: id,
      harness: "codex" as const,
      model: "codex:test",
      busy: flags.busy ?? false,
      hasDraft: false,
      archived: false,
      ...(flags.working === undefined ? {} : { working: flags.working }),
    });
    vi.mocked(host.sessions).mockResolvedValue([
      entry("busy", { busy: true }),
      entry("background", { working: true }),
      entry(source.id, { working: true }),
      entry("idle", { working: false }),
      entry("idle-unknown", {}),
    ]);
    const result = (await handleAgentApp(
      source,
      "working-list",
      "sessions.list",
      { workingOnly: true },
      host,
    )) as { sessions: { id: string; self?: boolean }[] };
    expect(result.sessions.map(({ id, self }) => ({ id, self: !!self }))).toEqual([
      { id: "busy", self: false },
      { id: "background", self: false },
      { id: source.id, self: true },
    ]);
  });

  it("rejects non-boolean sessions.list workingOnly", async () => {
    const { source, host } = fixture();
    for (const workingOnly of ["yes", 1, null]) {
      await expect(
        handleAgentApp(
          source,
          "bad-working-list",
          "sessions.list",
          { workingOnly },
          host,
        ),
      ).rejects.toThrow(/workingOnly.*boolean/i);
    }
  });

  describe("Operator project walls", () => {
    function policyFixture() {
      const { source, host } = fixture();
      const peer = { ...newSession("codex", "/tmp/peer"), id: "peer" };
      const client = {
        ...newSession("codex", "/clients/customer"),
        id: "client",
      };
      const off = { ...newSession("codex", "/tmp/off"), id: "off" };
      const own = { ...newSession("codex", source.cwd), id: "other" };
      host.session = vi.fn(
        async (id) => [own, peer, client, off].find((s) => s.id === id) ?? null,
      );
      host.sessions = vi.fn(async (cwd) =>
        [own, peer, client, off]
          .filter((s) => s.cwd === cwd)
          .map((s) => ({
            id: s.id,
            title: s.title,
            harness: s.harness,
            model: s.model,
            busy: false,
            hasDraft: false,
            archived: false,
          })),
      );
      host.projects = async () => [
        peer.cwd,
        client.cwd,
        off.cwd,
        source.cwd,
        `${peer.cwd}/`,
      ];
      host.policy = async () => ({
        version: 1,
        clientFolders: ["/clients"],
        projects: { [off.cwd]: { operator: false } },
      });
      return { source, host, peer, client, off, own };
    }

    it.each(["sessions.read", "sessions.send", "sessions.draft"])(
      "allows personal to personal by id for %s",
      async (action) => {
        const { source, host, peer } = policyFixture();
        await expect(
          handleAgentApp(
            source,
            "peer-id",
            action,
            {
              sessionId: peer.id,
              ...(action === "sessions.read" ? {} : { prompt: "Hello" }),
            },
            host,
          ),
        ).resolves.toBeDefined();
        if (action === "sessions.send") {
          expect(host.send).toHaveBeenCalledWith(
            peer.id,
            "Hello",
            "app-lead-peer-id",
          );
        }
      },
    );

    it.each(["sessions.read", "sessions.send", "sessions.draft"])(
      "hides Monos, habit runs and inbox asks in other projects by id for %s",
      async (action) => {
        const { source, host, peer } = policyFixture();
        const mono = { ...newSession("claude", "/tmp/mono-home"), id: "mono" };
        const habit = { ...newSession("claude", peer.cwd), id: "habit" };
        const ask = { ...newSession("claude", peer.cwd), id: "ask", inboxAsk: true };
        const listed = [mono, habit, ask];
        const lookup = host.session;
        host.session = vi.fn(
          async (id) => listed.find((s) => s.id === id) ?? lookup(id),
        );
        host.isMono = (id) => id === mono.id;
        host.isHabitRun = (id) => id === habit.id;
        for (const id of listed.map((s) => s.id)) {
          await expect(
            handleAgentApp(
              source,
              `hidden-${id}`,
              action,
              {
                sessionId: id,
                ...(action === "sessions.read" ? {} : { prompt: "Hello" }),
              },
              host,
            ),
          ).rejects.toThrow("Session was not found");
        }
        expect(host.send).not.toHaveBeenCalled();
      },
    );

    it.each(["sessions.read", "sessions.send", "sessions.draft"])(
      "hides client and off targets by id for %s",
      async (action) => {
        const { source, host, client, off } = policyFixture();
        for (const id of [client.id, off.id, "missing"]) {
          await expect(
            handleAgentApp(
              source,
              "hidden-id",
              action,
              {
                sessionId: id,
                ...(action === "sessions.read" ? {} : { prompt: "Hello" }),
              },
              host,
            ),
          ).rejects.toThrow(/^Session was not found$/);
        }
        expect(host.send).not.toHaveBeenCalled();
        expect(host.draft).not.toHaveBeenCalled();
      },
    );

    it("gives client callers the source-client reason on an id lookup", async () => {
      const { source, host, peer, client } = policyFixture();
      source.cwd = client.cwd;
      await expect(
        handleAgentApp(
          source,
          "client-out",
          "sessions.read",
          { sessionId: peer.id },
          host,
        ),
      ).rejects.toThrow(
        "customer is a client project, so this session can only reach sessions in customer.",
      );
    });

    it.each(["/clients/customer", "customer"])(
      "gives an explicit client project %s its denial message",
      async (project) => {
        const { source, host, client } = policyFixture();
        await expect(
          handleAgentApp(
            source,
            "client-explicit",
            "sessions.read",
            { sessionId: client.id, project },
            host,
          ),
        ).rejects.toThrow(
          "That session is in a client project (customer), which other projects cannot reach.",
        );
      },
    );

    it("shows reachable projects in own-first order and lists a named project", async () => {
      const { source, host, peer } = policyFixture();
      const projects = [
        { name: "project", path: source.cwd, client: false },
        { name: "peer", path: peer.cwd, client: false },
      ];
      await expect(
        handleAgentApp(source, "own-list", "sessions.list", {}, host),
      ).resolves.toMatchObject({ cwd: source.cwd, projects });
      await expect(
        handleAgentApp(
          source,
          "peer-list",
          "sessions.list",
          { project: "peer" },
          host,
        ),
      ).resolves.toMatchObject({
        cwd: peer.cwd,
        projects,
        sessions: [{ id: peer.id }],
      });
    });

    it("omits client aliases from project lists and unknown-project hints", async () => {
      const { source, host, peer, client } = policyFixture();
      host.projects = async () => ["/tmp/private-alias", peer.cwd];
      host.canonical = async (path) => path === "/tmp/private-alias" ? client.cwd : path;
      await expect(handleAgentApp(source, "list", "sessions.list", {}, host))
        .resolves.toMatchObject({ projects: [{ path: source.cwd }, { path: peer.cwd }] });
      await expect(handleAgentApp(source, "hints", "sessions.list", { project: "missing" }, host))
        .rejects.toThrow(/Reachable projects: project, peer$/);
    });

    it("lists only the caller's project when its real path is client-only", async () => {
      const { source, host, client } = policyFixture();
      host.canonical = async (path) => path === source.cwd ? client.cwd : path;
      await expect(handleAgentApp(source, "list", "sessions.list", {}, host))
        .resolves.toMatchObject({ projects: [{ path: source.cwd, client: true }] });
    });

    it("marks only the caller's own session as self", async () => {
      const { source, host } = policyFixture();
      const listed = host.sessions;
      host.sessions = vi.fn(async (cwd: string) => [
        ...(await listed(cwd)),
        {
          id: source.id,
          title: source.title,
          harness: source.harness,
          model: source.model,
          busy: true,
          hasDraft: false,
          archived: false,
        },
      ]);
      const result = (await handleAgentApp(
        source,
        "self-list",
        "sessions.list",
        {},
        host,
      )) as { sessions: { id: string; self?: boolean }[] };
      expect(
        result.sessions.map(({ id, self }) => ({ id, self: !!self })),
      ).toEqual([
        { id: "other", self: false },
        { id: source.id, self: true },
      ]);
    });

    it("rejects unknown or ambiguous project names with reachable choices", async () => {
      const { source, host } = policyFixture();
      host.projects = async () => ["/a/peer", "/b/peer", "/clients/customer"];
      for (const project of ["missing", "peer"]) {
        await expect(
          handleAgentApp(source, "name", "sessions.list", { project }, host),
        ).rejects.toThrow(/project.*peer/);
      }
      await expect(
        handleAgentApp(
          source,
          "hidden-name",
          "sessions.list",
          { project: "missing" },
          host,
        ),
      ).rejects.not.toThrow("customer");
    });

    it("starts in a reachable project named by the caller", async () => {
      const { source, host, peer } = policyFixture();
      await handleAgentApp(
        source,
        "peer-start",
        "sessions.start",
        { project: "peer", prompt: "Review" },
        host,
      );
      expect(host.start).toHaveBeenCalledWith(
        expect.objectContaining({ cwd: peer.cwd }),
        "app-lead-peer-start",
      );
    });

    it.each([
      "/tmp/../clients/customer",
      "/tmp/off/.",
      "../clients/customer",
      "relative/project",
      "C:\\personal\\..\\clients\\customer",
      "/tmp//off",
      "//clients/customer",
      "remote://host//clients/customer",
    ])("rejects project path aliases before launching: %s", async (project) => {
      const { source, host } = policyFixture();
      await expect(
        handleAgentApp(
          source,
          "alias",
          "sessions.start",
          { project, prompt: "Review" },
          host,
        ),
      ).rejects.toThrow(
        "project must be an absolute path without empty, . or .. segments",
      );
      expect(host.start).not.toHaveBeenCalled();
    });

    it.each([
      "C://clients/customer",
      "C:////clients/customer",
      "\\\\?\\C:\\clients\\customer",
      "//?/C:/clients/customer",
      "/\\server\\clients\\customer",
      "\\/server/clients/customer",
    ])("rejects drive path aliases on Windows: %s", async (project) => {
      testPlatform.windows = true;
      const { source, host } = policyFixture();
      await expect(
        handleAgentApp(
          source,
          "drive-alias",
          "sessions.start",
          { project, prompt: "Review" },
          host,
        ),
      ).rejects.toThrow(
        "project must be an absolute path without empty, . or .. segments",
      );
      expect(host.start).not.toHaveBeenCalled();
    });

    it.each([
      "C:/personal/app",
      "\\\\server\\personal\\app",
      "//server/personal/app",
    ])("accepts canonical Windows project paths: %s", async (project) => {
      testPlatform.windows = true;
      const { source, host } = policyFixture();
      await expect(
        handleAgentApp(
          source,
          "windows-path",
          "sessions.start",
          { project, prompt: "Review" },
          host,
        ),
      ).resolves.toMatchObject({ cwd: project });
    });

    it.each([
      "sessions.list",
      "sessions.start",
      "sessions.read",
      "sessions.send",
      "sessions.draft",
    ])("denies source-off cross-project %s", async (action) => {
      const { source, host, peer } = policyFixture();
      host.policy = async () => ({
        version: 1,
        clientFolders: [],
        projects: { [source.cwd]: { operator: false } },
      });
      for (const project of [undefined, peer.cwd]) {
        if (
          project === undefined &&
          ["sessions.list", "sessions.start"].includes(action)
        ) {
          continue;
        }
        const input = {
          ...(project ? { project } : {}),
          ...(action === "sessions.list" ? {} : { prompt: "Hello" }),
          ...(["sessions.read", "sessions.send", "sessions.draft"].includes(
            action,
          )
            ? { sessionId: peer.id }
            : {}),
        };
        if (action === "sessions.read") {
          delete (input as { prompt?: string }).prompt;
        }
        await expect(
          handleAgentApp(source, "off-out", action, input, host),
        ).rejects.toThrow("Operator is off in project.");
      }
    });

    it("allows same-project access for a client project", async () => {
      const { source, host, own } = policyFixture();
      host.policy = async () => ({
        version: 1,
        clientFolders: [],
        projects: { [source.cwd]: { client: true } },
      });
      await expect(
        handleAgentApp(
          source,
          "client-own",
          "sessions.read",
          { sessionId: own.id },
          host,
        ),
      ).resolves.toBeDefined();
      await expect(
        handleAgentApp(source, "client-list", "sessions.list", {}, host),
      ).resolves.toMatchObject({
        projects: [{ path: source.cwd, client: true }],
      });
    });

    it.each([
      ["sessions.list", {}],
      ["sessions.read", { sessionId: "other" }],
      ["sessions.send", { sessionId: "other", prompt: "Hi" }],
      ["sessions.start", { prompt: "Hi" }],
      ["notes.list", {}],
      ["models.list", {}],
    ])(
      "blocks %s in the caller's own project once Operator is off",
      async (action, input) => {
        const { source, host } = policyFixture();
        host.policy = async () => ({
          version: 1,
          clientFolders: [],
          projects: { [source.cwd]: { client: true, operator: false } },
        });
        await expect(
          handleAgentApp(source, "off-own", action, input, host),
        ).rejects.toThrow("Operator is off in project.");
        expect(host.send).not.toHaveBeenCalled();
        expect(host.start).not.toHaveBeenCalled();
      },
    );

    it("fails closed when the policy cannot be read, except for Monos", async () => {
      const { source, host, own } = policyFixture();
      host.policy = async () => {
        throw new Error("Operator policy is malformed: version must be 1");
      };
      await expect(
        handleAgentApp(
          source,
          "bad-policy",
          "sessions.read",
          { sessionId: own.id },
          host,
        ),
      ).rejects.toThrow("Operator policy is malformed");
      host.monoOf = () => ({ id: "mono", projects: [source.cwd] });
      host.isMono = () => true;
      await expect(
        handleAgentApp(source, "bad-policy-mono", "sessions.list", {}, host),
      ).resolves.toMatchObject({ cwd: source.cwd });
    });

    it("reads the policy once per request", async () => {
      const { source, host, peer } = policyFixture();
      const policy = host.policy!;
      const spy = vi.fn(() => policy());
      host.policy = spy;
      await handleAgentApp(
        source,
        "once",
        "sessions.send",
        { sessionId: peer.id, prompt: "Hello" },
        host,
      );
      expect(spy).toHaveBeenCalledTimes(1);
      await handleAgentApp(source, "twice", "sessions.list", {}, host);
      expect(spy).toHaveBeenCalledTimes(2);
    });

    it("keeps a Mono's previous chat private after New chat", async () => {
      const { source, host, peer } = policyFixture();
      rememberPastChat("mono", { id: peer.id, title: "Previous chat", at: 1 });
      await expect(handleAgentApp(source, "list-old", "sessions.list", {
        project: peer.cwd,
      }, host)).resolves.toMatchObject({ sessions: [] });
      for (const project of [undefined, peer.cwd]) {
        await expect(handleAgentApp(source, "read-old", "sessions.read", {
          sessionId: peer.id, project,
        }, host)).rejects.toThrow("Session was not found");
      }
    });

    function hiddenFixture() {
      const base = policyFixture();
      const { host, peer } = base;
      const mono = { ...newSession("claude", peer.cwd), id: "mono" };
      const habit = { ...newSession("claude", peer.cwd), id: "habit" };
      const ask = {
        ...newSession("claude", peer.cwd),
        id: "ask",
        inboxAsk: true,
      } as Session;
      const lead = {
        ...newSession("claude", peer.cwd),
        id: "lead-run",
        orchestrationLeadId: "run-1",
      } as Session;
      const hidden = [mono, habit, ask, lead];
      const lookup = host.session;
      const listing = host.sessions;
      host.session = vi.fn(
        async (id) => hidden.find((s) => s.id === id) ?? lookup(id),
      );
      host.sessions = vi.fn(async (cwd) => [
        ...(await listing(cwd)),
        // The app's listing already leaves leads out.
        ...hidden
          .filter((s) => s.cwd === cwd && !s.orchestrationLeadId)
          .map((s) => ({
            id: s.id,
            title: s.title,
            harness: s.harness,
            model: s.model,
            busy: false,
            hasDraft: false,
            archived: false,
            ...(s.inboxAsk ? { inboxAsk: true } : {}),
          })),
      ]);
      host.isMono = (id) => id === mono.id;
      host.isHabitRun = (id) => id === habit.id;
      return { ...base, hidden };
    }

    it.each(["sessions.read", "sessions.send", "sessions.draft"])(
      "hides Monos, habit runs, inbox asks and leads when the project is named for %s",
      async (action) => {
        const { source, host, peer, hidden } = hiddenFixture();
        for (const target of hidden) {
          for (const project of [peer.cwd, "peer"]) {
            await expect(
              handleAgentApp(
                source,
                `named-${target.id}`,
                action,
                {
                  sessionId: target.id,
                  project,
                  ...(action === "sessions.read" ? {} : { prompt: "Hello" }),
                },
                host,
              ),
            ).rejects.toThrow("Session was not found");
          }
        }
        expect(host.send).not.toHaveBeenCalled();
        expect(host.draft).not.toHaveBeenCalled();
      },
    );

    it("leaves Monos, habit runs, inbox asks and leads out of another project's listing", async () => {
      const { source, host, peer } = hiddenFixture();
      const result = (await handleAgentApp(
        source,
        "list-peer",
        "sessions.list",
        { project: peer.cwd },
        host,
      )) as { sessions: { id: string }[] };
      expect(result.sessions.map((s) => s.id)).toEqual([peer.id]);
    });

    it("checks the wall on the real path behind a symlink or a retyped case", async () => {
      const { source, host, client } = policyFixture();
      const linked = { ...newSession("codex", "/tmp/link"), id: "linked" };
      const lookup = host.session;
      const listing = host.sessions;
      host.session = vi.fn(async (id) =>
        id === linked.id ? linked : lookup(id),
      );
      host.sessions = vi.fn(async (cwd) =>
        cwd === linked.cwd
          ? [
              {
                id: linked.id,
                title: linked.title,
                harness: linked.harness,
                model: linked.model,
                busy: false,
                hasDraft: false,
                archived: false,
              },
            ]
          : listing(cwd),
      );
      host.canonical = async (path) =>
        path === "/tmp/link" || path === "/Clients/Customer"
          ? client.cwd
          : path;
      for (const project of ["/tmp/link", "/Clients/Customer"]) {
        await expect(
          handleAgentApp(
            source,
            "via-link",
            "sessions.start",
            { project, prompt: "Review" },
            host,
          ),
        ).rejects.toThrow("client project (customer)");
      }
      await expect(
        handleAgentApp(
          source,
          "linked-id",
          "sessions.read",
          { sessionId: linked.id },
          host,
        ),
      ).rejects.toThrow(/^Session was not found$/);
      expect(host.start).not.toHaveBeenCalled();
    });

    it("applies policy paths written through a symlink at their real location", async () => {
      const { source, host, peer } = policyFixture();
      const real = (path: string) => path.replace(/^\/link\//, "/real/");
      const client = { ...newSession("codex", "/real/clients/x"), id: "rc" };
      const off = { ...newSession("codex", "/real/off"), id: "ro" };
      host.session = vi.fn(
        async (id) => [peer, client, off].find((s) => s.id === id) ?? null,
      );
      host.canonical = async (path) => real(path);
      host.policy = async () => ({
        version: 1,
        clientFolders: ["/link/clients"],
        projects: { "/link/off": { operator: false } },
      });
      for (const id of [client.id, off.id]) {
        await expect(
          handleAgentApp(source, "real-id", "sessions.read", { sessionId: id }, host),
        ).rejects.toThrow(/^Session was not found$/);
      }
      await expect(
        handleAgentApp(
          source,
          "real-start",
          "sessions.start",
          { project: "/real/clients/y", prompt: "Review" },
          host,
        ),
      ).rejects.toThrow("client project");
      await expect(
        handleAgentApp(
          { ...source, cwd: "/real/off" },
          "real-off",
          "sessions.list",
          {},
          host,
        ),
      ).rejects.toThrow("Operator is off in off.");
    });

    it("starts an unlisted path at its real location", async () => {
      const { source, host } = policyFixture();
      host.canonical = async (path) =>
        path === "/tmp/Personal/App" ? "/tmp/personal/app" : path;
      await expect(
        handleAgentApp(
          source,
          "real-path",
          "sessions.start",
          { project: "/tmp/Personal/App", prompt: "Review" },
          host,
        ),
      ).resolves.toMatchObject({ cwd: "/tmp/personal/app" });
    });

    it.each([
      "sessions.stop",
      "sessions.archive",
      "sessions.delete",
      "folders.list",
      "folders.move",
      "worktrees.list",
      "worktrees.create",
    ])("keeps %s in the caller's own project", async (action) => {
      const { source, host, peer } = policyFixture();
      const input = {
        project: peer.cwd,
        ...(action.startsWith("sessions.") || action === "folders.move"
          ? { sessionId: peer.id }
          : {}),
        ...(action === "folders.move" ? { newFolderName: "Peers" } : {}),
        ...(action === "worktrees.create" ? { branch: "feature" } : {}),
      };
      await expect(
        handleAgentApp(source, "manage-peer", action, input, host),
      ).rejects.toThrow(`${action} only works in this session's own project`);
    });

    it("keeps Mono and habit project-roster behavior even when policy denies it", async () => {
      const { source, host, client } = policyFixture();
      host.monoOf = () => ({ id: "mono", projects: [client.cwd] });
      for (const mono of [true, false]) {
        host.isMono = () => mono;
        host.isHabitRun = () => !mono;
        await expect(
          handleAgentApp(source, "mono-list", "sessions.list", {}, host),
        ).resolves.toEqual({
          cwd: client.cwd,
          sessions: (await host.sessions(client.cwd)).map((s) => ({ ...s, working: false })),
        });
      }
    });
  });
});

describe("slot 6b: sessions a session starts", () => {
  afterEach(() => {
    availableHarnesses.clear();
    availableHarnesses.add("codex");
    localStorage.removeItem(SMOKE_ACCOUNTS_KEY);
    setClientSeatConfig(null);
  });

  function startedSession(host: AgentAppHost): Session {
    const [launch, id] = vi.mocked(host.start).mock.calls.at(-1)!;
    return {
      ...newSession(launch.harness, launch.cwd, launch.model, launch.runtimeMode),
      ...launch.sessionPatch,
      id,
      blocks: [{ id: "u1", role: "user", text: launch.prompt }],
    };
  }

  it("keeps the habit permission ceiling on children and reopened follow-up turns", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    host.isHabitRun = (id) => id === source.id;
    vi.mocked(host.session).mockResolvedValue({
      ...newSession("codex", source.cwd, undefined, "full-access"),
      id: "other",
    });
    await handleAgentApp(source, "child", "sessions.start", {
      harness: "claude", prompt: "Review this", runtimeMode: "supervised",
    }, host);
    const child = startedSession(host);
    host.isHabitRun = () => false;
    await expect(handleAgentApp(child, "raise", "sessions.start", {
      prompt: "Do more", runtimeMode: "full-access",
    }, host)).rejects.toThrow("above");

    await handleAgentApp(child, "next", "sessions.start", { prompt: "Check this" }, host);
    const reopened = recordToSession({
      ...sanitizeSessionForPersist(startedSession(host)), createdAt: 1, updatedAt: 2,
    });
    reopened.blocks.push({ id: "u2", role: "user", text: "Follow up" });
    reopened.runtimeMode = "full-access";
    await expect(handleAgentApp(reopened, "relay", "sessions.send", {
      sessionId: "other", prompt: "Do more",
    }, host)).rejects.toThrow("above");
    expect(host.start).toHaveBeenCalledTimes(2);
    expect(host.send).not.toHaveBeenCalled();
  });

  it("keeps a resumed relay within the habit limits until an independent typed turn", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    availableHarnesses.add("grok");
    source.habitDelegation = { runtimeMode: "supervised", clientOnly: true };
    const relay = newSession("claude", source.cwd);
    relay.habitTurn = requireDelegationMode(source, relay, true);
    relay.blocks.push({ id: "u1", role: "user", text: "Review this" });
    const input = { prompt: "Continue", runtimeMode: "full-access" };
    await expect(handleAgentApp(relay, "relay", "sessions.start", input, host))
      .rejects.toThrow("above");
    const restored = recordToSession({
      ...sanitizeSessionForPersist(relay), createdAt: 1, updatedAt: 2,
    });
    expect(restored.habitTurn).toEqual(source.habitDelegation);
    restored.habitTurn = habitTurnForSubmit(restored, { continuation: true });
    await expect(handleAgentApp(restored, "resume", "sessions.start", input, host))
      .rejects.toThrow("above");
    await expect(handleAgentApp(restored, "outside", "sessions.start", {
      prompt: "Review this", harness: "grok",
    }, host)).rejects.toThrow("Claude Code, Codex or Antigravity");
    // Even identical text typed into the composer starts an independent turn.
    restored.habitTurn = habitTurnForSubmit(restored);
    restored.blocks.push({ id: "u2", role: "user", text: CONTINUE_PROMPT });
    await handleAgentApp(restored, "ordinary", "sessions.start", {
      ...input, harness: "grok",
    }, host);
    expect(host.start).toHaveBeenCalledOnce();
  });

  it("does not revive a child's relay limits when continuing a typed turn", () => {
    const child = newSession("codex", "/tmp/project");
    child.habitDelegation = { runtimeMode: "supervised" };
    child.habitTurn = { runtimeMode: "auto", clientOnly: true };
    expect(habitTurnForSubmit(child, { continuation: true })).toEqual({
      runtimeMode: "supervised", clientOnly: true,
    });

    child.runtimeMode = "auto";
    child.habitTurn = habitTurnForSubmit(child);
    expect(habitTurnForSubmit(child, { continuation: true })).toBeUndefined();
  });

  it("keeps a Mono's generated quota continuation restricted through the outbox", () => {
    const { source } = fixture();
    source.habitTurn = { runtimeMode: "supervised", clientOnly: true };
    source.usageLimit = {};
    const resumed: Session = {
      ...source,
      usageLimit: undefined,
      queueStatus: "active",
      queuedMessages: [
        {
          id: "continue",
          text: CONTINUE_PROMPT,
          habitTurn: source.habitTurn,
          attachments: [],
        },
      ],
    };
    const restored = recordToSession({
      ...sanitizeSessionForPersist(resumed), createdAt: 1, updatedAt: 2,
    });
    const [head] = restored.queuedMessages!;
    expect(head.text).toBe(CONTINUE_PROMPT);
    expect(head.habitTurn).toEqual(source.habitTurn);
    const limits = habitTurnForSubmit(restored, { queuedMessageId: head.id });
    expect(limits).toEqual(source.habitTurn);
    expect(habitTargetDenial(limits!, { harness: "grok", runtimeMode: "supervised" })).toBe(
      "This client habit can only delegate to Claude Code, Codex or Antigravity.",
    );
    expect(habitTargetDenial(limits!, { harness: "antigravity", runtimeMode: "supervised" })).toBeUndefined();
    expect(habitTargetDenial(limits!, { harness: "codex", runtimeMode: "full-access" })).toMatch(/above/);
  });

  it("distinguishes an app notification from a typed message in a resumed Mono outbox", () => {
    const { source } = fixture();
    source.habitTurn = { runtimeMode: "supervised", clientOnly: true };
    source.usageLimit = {};
    source.queuedMessages = [
      { id: "report", text: "Worker done", attachments: [],
        monoSessionCompletion: { sessionId: "worker", title: "Review", status: "completed" } },
      { id: "typed", text: CONTINUE_PROMPT, attachments: [] },
    ];
    const resumed: Session = {
      ...source,
      usageLimit: undefined,
      queueStatus: "active",
    };
    expect(habitTurnForSubmit(resumed, { queuedMessageId: "report" })).toEqual(source.habitTurn);
    expect(habitTurnForSubmit(resumed, { queuedMessageId: "typed" })).toBeUndefined();
  });

  it("keeps the habit's limits on a report turn that carries no queue row", () => {
    const { source } = fixture();
    source.habitTurn = { runtimeMode: "supervised", clientOnly: true };
    const monoSessionCompletion = { sessionId: "worker", title: "Review", status: "completed" as const };
    expect(habitTurnForSubmit(source, { monoSessionCompletion })).toEqual(source.habitTurn);
    expect(habitTurnForSubmit(source, {})).toBeUndefined();
  });

  it("checks a fresh handoff and carries the strictest habit limits into the replacement", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    availableHarnesses.add("grok");
    source.habitDelegation = { runtimeMode: "supervised" };
    source.habitTurn = { runtimeMode: "auto", clientOnly: true };
    expect(() => habitHandoffPatch(source, "grok")).toThrow("Claude Code, Codex or Antigravity");
    expect(() => habitHandoffPatch({ ...source, runtimeMode: "full-access" }, "claude")).toThrow("above");
    const replacement = {
      ...newSession("claude", source.cwd, undefined, source.runtimeMode),
      ...habitHandoffPatch(source, "claude"),
    };
    expect(replacement.habitDelegation).toEqual({ runtimeMode: "supervised", clientOnly: true });
    await expect(handleAgentApp(replacement, "raise", "sessions.start", {
      prompt: "Continue", runtimeMode: "full-access",
    }, host)).rejects.toThrow("above");
    await expect(handleAgentApp(replacement, "outside", "sessions.start", {
      prompt: "Continue", harness: "grok",
    }, host)).rejects.toThrow("Claude Code, Codex or Antigravity");
    expect(host.start).not.toHaveBeenCalled();
  });

  it("keeps restricted turns out of a Mono queue that cannot carry their limits", async () => {
    const { source, host } = fixture();
    source.habitDelegation = { runtimeMode: "supervised", clientOnly: true };
    host.isMono = (id) => id === "other";
    const target = { ...newSession("claude", source.cwd), id: "other" };
    vi.mocked(host.session).mockResolvedValue(target);
    const input = { sessionId: target.id, prompt: "Review this" };
    await handleAgentApp(source, "direct", "sessions.send", input, host);
    target.queuedMessages = [{ id: "first", text: "Waiting", attachments: [] }];
    await expect(handleAgentApp(source, "queued", "sessions.send", input, host))
      .rejects.toThrow("queue");
    expect(host.send).toHaveBeenCalledOnce();
  });

  it.each(["sessions.send", "sessions.start"] as const)(
    "blocks %s to Grok from a client habit and its descendants",
    async (action) => {
      const { source, host } = fixture();
      availableHarnesses.add("claude");
      availableHarnesses.add("grok");
      host.isHabitRun = (id) => id === source.id;
      source.habitDelegation = { runtimeMode: source.runtimeMode, clientOnly: true };
      await handleAgentApp(source, "allowed", "sessions.start", {
        harness: "claude", prompt: "Review this",
      }, host);
      const child = recordToSession({
        ...sanitizeSessionForPersist(startedSession(host)), createdAt: 1, updatedAt: 2,
      });
      vi.mocked(host.session).mockResolvedValue({
        ...newSession("grok", source.cwd), id: "other",
      });
      const target = action === "sessions.send" ? { sessionId: "other" } : { harness: "grok" };
      const relay = newSession("claude", source.cwd);
      relay.habitDelegation = { runtimeMode: "supervised" };
      relay.habitTurn = requireDelegationMode(source, relay, true);
      for (const caller of [source, child, relay]) {
        await expect(handleAgentApp(caller, "outside", action, {
          ...target, prompt: "Confidential review",
        }, host)).rejects.toThrow("Claude Code, Codex or Antigravity");
      }
      expect(host.start).toHaveBeenCalledOnce();
      expect(host.send).not.toHaveBeenCalled();
    },
  );

  it("sends the brief as the first message and remembers the lead", async () => {
    const { source, host } = fixture();
    const result = (await handleAgentApp(
      source,
      "brief-1",
      "sessions.start",
      {
        prompt: "Start with the lexer.",
        brief: { goal: "Accept tabs", branch: "feat/tabs", check: "npm test" },
      },
      host,
    )) as { brief?: boolean; handback?: boolean };
    expect(result).toMatchObject({ brief: true, handback: true });
    const launch = vi.mocked(host.start).mock.calls[0][0];
    expect(launch.prompt).toMatch(/^Brief\nGoal: Accept tabs\n/);
    expect(launch.prompt).toContain("Start with the lexer.");
    expect(launch.reveal).toBe(false);
    expect(launch.sessionPatch).toMatchObject({
      startedBy: "lead",
      brief: { goal: "Accept tabs", branch: "feat/tabs", check: "npm test" },
    });
  });

  it("rejects a bad brief", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(
        source,
        "brief-bad",
        "sessions.start",
        { prompt: "x", brief: { goal: "" } },
        host,
      ),
    ).rejects.toThrow("brief.goal");
  });

  it("does not ask a Mono's launches for a handback", async () => {
    const { source, host } = fixture();
    host.isMono = () => true;
    host.monoOf = () => ({ id: "mono", projects: [source.cwd] });
    await handleAgentApp(
      source,
      "mono-1",
      "sessions.start",
      { prompt: "x", notifyOnComplete: false },
      host,
    );
    const launch = vi.mocked(host.start).mock.calls[0][0];
    expect(launch.sessionPatch?.startedBy).toBeUndefined();
  });

  it("blocks Cursor on a linked client checkout of a personal project", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("cursor");
    host.policy = async () => ({ version: 1, clientFolders: ["/client"], projects: {} });
    host.canonical = async (path) => path === featureWorktree.path ? "/client/tree" : path;
    await expect(handleAgentApp(source, "linked", "sessions.start",
      { prompt: "x", harness: "cursor", worktreeCwd: featureWorktree.path }, host,
    )).rejects.toThrow("client project");
    expect(host.start).not.toHaveBeenCalled();
  });

  it("keeps the lead's client restriction when launching in a different checkout", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("cursor");
    source.worktreeCwd = featureWorktree.path;
    host.canonical = async (path) => path === featureWorktree.path ? "/client/tree" : path;
    host.policy = async () => ({
      version: 1, clientFolders: ["/client"], projects: {},
      models: { frontend: [
        { harness: "cursor", model: modelsFor("cursor")[0].id, weight: 90 },
        { harness: "codex", model: "codex:test", weight: 50 },
      ] },
    });
    for (const target of [{ workspaceMode: "worktree" }, { worktreeCwd: source.cwd }]) {
      await expect(handleAgentApp(source, "outside", "sessions.start",
        { prompt: "x", harness: "cursor", ...target }, host,
      )).rejects.toThrow("client project");
    }
    expect(host.start).not.toHaveBeenCalled();
    await expect(handleAgentApp(source, "role-tree", "sessions.start",
      { prompt: "x", role: "frontend", workspaceMode: "worktree" }, host,
    )).resolves.toMatchObject({ harness: "codex" });
    expect(vi.mocked(host.start).mock.calls[0][0].worktreeCwd).toBeUndefined();
  });

  it("starts only the allowed agents in a client project", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("cursor");
    availableHarnesses.add("claude");
    availableHarnesses.add("antigravity");
    host.policy = async () => ({
      version: 1,
      clientFolders: ["/tmp"],
      projects: {},
    });
    await expect(
      handleAgentApp(
        source,
        "client-cursor",
        "sessions.start",
        { prompt: "x", harness: "cursor" },
        host,
      ),
    ).rejects.toThrow("is a client project; start a claude, codex or antigravity session there");
    await expect(
      handleAgentApp(source, "client-codex", "sessions.start", { prompt: "x" }, host),
    ).resolves.toMatchObject({ harness: "codex", cwd: source.cwd });
    await expect(
      handleAgentApp(source, "client-agy", "sessions.start", { prompt: "x", harness: "antigravity" }, host),
    ).resolves.toMatchObject({ harness: "antigravity", cwd: source.cwd });
    await expect(
      handleAgentApp(
        source,
        "client-elsewhere",
        "sessions.start",
        { prompt: "x", project: "/elsewhere/other" },
        host,
      ),
    ).rejects.toThrow();
  });

  it("explains a lower-weight builder resetting soon and honours the global switches", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    availableHarnesses.add("codex");
    const models = { frontend: [
      { harness: "codex" as const, model: modelsFor("codex")[0].id, weight: 90 },
      { harness: "claude" as const, model: modelsFor("claude")[0].id, weight: 50 },
    ] };
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": { plan: "Ultra", usedPercent: 57, resetsAt: "+14h", windowMinutes: 10_080 },
    }));
    host.policy = async () => ({ version: 1, projects: {}, clientFolders: [], models });
    const input = { prompt: "x", role: "frontend" };
    await expect(handleAgentApp(source, "burn", "sessions.start", input, host)).resolves.toMatchObject({
      harness: "claude", note: "Claude first: 43% left, resets in 14h",
    });
    saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:work": { plan: "Ultra", usedPercent: 57, resetsAt: "+14h", windowMinutes: 10_080 },
    }));
    await expect(handleAgentApp(source, "pinned", "sessions.start", { ...input, account: "default" }, host))
      .resolves.toMatchObject({ harness: "codex" });
    host.policy = async () => ({
      version: 1, projects: {}, clientFolders: [], models,
      routing: { burn: { enabled: false, hours: 36, minLeft: 10 }, pace: false, reserve: {} },
    });
    await expect(handleAgentApp(source, "off", "sessions.start", input, host)).resolves.toMatchObject({ harness: "codex" });
  });

  it("slot 8b: a builder role takes its model from the table and skips what is out of quota", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    availableHarnesses.add("codex");
    const codexModel = modelsFor("codex")[0].id;
    const claudeModel = modelsFor("claude")[0].id;
    const policy = {
      version: 1 as const,
      clientFolders: [],
      projects: {},
      models: {
        frontend: [
          { harness: "codex" as const, model: codexModel, weight: 90 },
          { harness: "claude" as const, model: claudeModel, weight: 50 },
        ],
      },
    };
    host.policy = async () => policy;
    const first = (await handleAgentApp(
      source, "role-1", "sessions.start", { prompt: "x", role: "frontend" }, host,
    )) as { harness: string; model: string; note?: string };
    expect(first).toMatchObject({ harness: "codex", model: codexModel });
    expect(first.note).toBeUndefined();

    // Out of quota: the next row runs, and the reply says why.
    const at = new Date(2026, 0, 1, 14, 0).getTime();
    host.quotaUntil = (harness) => (harness === "codex" ? at : undefined);
    const second = (await handleAgentApp(
      source, "role-2", "sessions.start", { prompt: "x", role: "frontend" }, host,
    )) as { harness: string; model: string; note?: string };
    expect(second).toMatchObject({ harness: "claude", model: claudeModel });
    expect(second.note).toBe("Codex skipped: out of quota until 14:00");

    // Changing the table changes the next pick.
    policy.models.frontend[1].weight = 95;
    host.quotaUntil = undefined;
    const third = (await handleAgentApp(
      source, "role-3", "sessions.start", { prompt: "x", role: "frontend" }, host,
    )) as { harness: string };
    expect(third.harness).toBe("claude");

    // A lead start marks the new session as a lead.
    await handleAgentApp(source, "role-lead", "sessions.start", { prompt: "x", role: "lead" }, host);
    expect(vi.mocked(host.start).mock.calls.at(-1)![0].sessionPatch?.lead?.since).toBeTypeOf("number");
  });

  it("slot 8b: a role pick treats a client project reached by another path spelling as client", async () => {
    const { source, host } = fixture();
    availableHarnesses.add("claude");
    availableHarnesses.add("codex");
    availableHarnesses.add("cursor");
    const cursorModel = modelsFor("cursor")[0].id;
    const codexModel = modelsFor("codex")[0].id;
    source.cwd = "/tmp/x-client";
    host.policy = async () => ({
      version: 1 as const,
      clientFolders: ["/private/tmp"],
      projects: {},
      models: {
        frontend: [
          { harness: "cursor" as const, model: cursorModel, weight: 90 },
          { harness: "codex" as const, model: codexModel, weight: 50 },
        ],
      },
    });
    host.canonical = async (path) => (path.startsWith("/tmp") ? `/private${path}` : path);
    await expect(
      handleAgentApp(source, "role-c", "sessions.start", { prompt: "x", role: "frontend" }, host),
    ).resolves.toMatchObject({ harness: "codex" });
  });

  it("never picks the client Codex seat outside its folder", async () => {
    setClientSeatConfig('{"folder":"acme"}');
    const { source, host } = fixture();
    saveProviderAccount({ id: "account-codex-3", provider: "codex", label: "codex-3" });
    localStorage.setItem(
      SMOKE_ACCOUNTS_KEY,
      JSON.stringify({
        "codex:default": { plan: "Pro", headroom: 50 },
        "codex:account-codex-3": { plan: "Team", headroom: 99 },
      }),
    );
    // Team ranks below Pro, so a worker would take it if it were allowed.
    const auto = (await handleAgentApp(
      source,
      "seat-auto",
      "sessions.start",
      { prompt: "x", account: "auto" },
      host,
    )) as { account?: string };
    expect(auto.account).toBe("default");
    const other = handleAgentApp(
      source,
      "seat-other",
      "sessions.start",
      { prompt: "x", account: "other" },
      host,
    );
    await expect(other).rejects.toThrow("No other codex account");
    await expect(
      handleAgentApp(
        source,
        "seat-named",
        "sessions.start",
        { prompt: "x", account: "codex-3" },
        host,
      ),
    ).rejects.toThrow("treated as a client seat");

    source.cwd = "/Users/test/Documents/projects/acme-demo";
    await expect(
      handleAgentApp(source, "seat-personal", "sessions.start", { prompt: "x", account: "codex-3" }, host),
    ).rejects.toThrow("treated as a client seat");

    const client = newSession("codex", "/Users/test/Documents/projects/upwork/Acme/app", "codex:test");
    client.id = "client";
    const inClient = (await handleAgentApp(
      client,
      "seat-client",
      "sessions.start",
      { prompt: "x", account: "codex-3" },
      host,
    )) as { account?: string };
    expect(inClient.account).toBe("account-codex-3");
  });

  it("refuses a selected codex-3 seat when Auto is off and no account is named", async () => {
    const { source, host } = fixture();
    saveProviderAccount({ id: "account-codex-3", provider: "codex", label: "codex-3" });
    setAutoAccount("codex", false);
    selectProviderAccount("codex", source.cwd, "account-codex-3");
    await expect(
      handleAgentApp(source, "seat-fallback", "sessions.start", { prompt: "x" }, host),
    ).rejects.toThrow("treated as a client seat");
  });
});

const WATCH_NOTE =
  "End your turn now. The app will message this chat when a check fails or a review arrives. Do not poll.";

describe("pull request watch", () => {
  const card = {
    sessionId: "lead",
    repo: "acme/widgets",
    number: 7,
    title: "Fix the latch",
    url: "https://github.com/acme/widgets/pull/7",
    state: "open" as const,
    passed: 1,
    failed: 0,
    pending: 0,
    watching: true,
    wakes: 0,
    polledAt: null,
  };

  beforeEach(() => {
    prWatch.prWatchSet.mockReset();
    prWatch.prWatchClear.mockReset();
    prWatch.prWatchSet.mockResolvedValue(card);
    prWatch.prWatchClear.mockResolvedValue(undefined);
  });

  it("watches the calling chat and refuses a sessionId in the request", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(source, "watch-other", "prs.watch", { sessionId: "other" }, host),
    ).rejects.toThrow("Unknown prs.watch fields: sessionId");
    expect(prWatch.prWatchSet).not.toHaveBeenCalled();
    await expect(
      handleAgentApp(source, "watch-1", "prs.watch", {}, host),
    ).resolves.toEqual({
      watching: true,
      pr: "acme/widgets#7",
      note: WATCH_NOTE,
    });
    expect(prWatch.prWatchSet).toHaveBeenCalledTimes(1);
    expect(prWatch.prWatchSet).toHaveBeenCalledWith(source.id, "agent");
  });

  it("passes on news the agent has not been told, and says to deal with it first", async () => {
    const { source, host } = fixture();
    const news = "PR #7 (Fix the latch) already has news:\nFailed checks: CI / unit";
    prWatch.prWatchSet.mockResolvedValue({ ...card, news });
    await expect(
      handleAgentApp(source, "watch-news", "prs.watch", {}, host),
    ).resolves.toEqual({
      watching: true,
      pr: "acme/widgets#7",
      news,
      note: "Deal with the news first: it will not be sent again. Then end your turn. The app will message this chat when a check fails or a review arrives. Do not poll.",
    });
  });

  it("returns a Rust rejection as the error text", async () => {
    const { source, host } = fixture();
    prWatch.prWatchSet.mockRejectedValue("This chat has no linked pull request.");
    const error = await handleAgentApp(source, "watch-2", "prs.watch", {}, host).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toBe("This chat has no linked pull request.");
  });

  it("stops watching the calling chat", async () => {
    const { source, host } = fixture();
    await expect(
      handleAgentApp(source, "unwatch-other", "prs.unwatch", { sessionId: "other" }, host),
    ).rejects.toThrow("Unknown prs.unwatch fields: sessionId");
    await expect(
      handleAgentApp(source, "unwatch-1", "prs.unwatch", {}, host),
    ).resolves.toEqual({ watching: false });
    expect(prWatch.prWatchClear).toHaveBeenCalledTimes(1);
    expect(prWatch.prWatchClear).toHaveBeenCalledWith(source.id);
  });

  it("says the watch is off when it was turned off during the call", async () => {
    const { source, host } = fixture();
    prWatch.prWatchSet.mockResolvedValue({ ...card, watching: false });
    await expect(
      handleAgentApp(source, "watch-cancelled", "prs.watch", {}, host),
    ).resolves.toEqual({
      watching: false,
      pr: "acme/widgets#7",
      note: "The watch was turned off. Do not wait for a message.",
    });
  });

  it("works with Operator off while sessions.archive still refuses", async () => {
    const { source, host } = fixture();
    host.policy = async () => ({
      version: 1,
      clientFolders: [],
      projects: { [source.cwd]: { operator: false } },
    });
    await expect(
      handleAgentApp(source, "watch-off", "prs.watch", {}, host),
    ).resolves.toMatchObject({ watching: true, pr: "acme/widgets#7" });
    await expect(
      handleAgentApp(source, "unwatch-off", "prs.unwatch", {}, host),
    ).resolves.toEqual({ watching: false });
    await expect(
      handleAgentApp(
        source,
        "archive-off",
        "sessions.archive",
        { sessionId: "other" },
        host,
      ),
    ).rejects.toThrow("Operator is off in project.");
    expect(host.remove).not.toHaveBeenCalled();
  });
});

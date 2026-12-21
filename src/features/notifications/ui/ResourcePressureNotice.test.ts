// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({
  invoke,
  isTauri: () => false,
  convertFileSrc: (path: string) => path,
}));
import { ResourcePressureNotice } from "./ResourcePressureNotice";
import { newSession } from "../../sessions/model/session";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  invoke.mockReset();
});

it("monitors silently without a footer and closes its dialog when the footer disappears", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage")
      return { cpuPercent: 95, memoryPressure: 1 };
    if (command === "resource_processes") return [];
    if (command === "resource_idle_sessions") return [];
    throw new Error(command);
  });
  const container = document.createElement("div");
  const footer = document.createElement("span");
  document.body.append(container, footer);
  const root = createRoot(container);
  const onPressureChange = vi.fn();
  const props = {
    sessions: { current: [] },
    onStopAgent: vi.fn(),
    onStopSession: vi.fn(),
    onPressureChange,
  };
  const render = (chipHost?: HTMLElement) =>
    act(async () => {
      root.render(
        createElement(ResourcePressureNotice, { ...props, chipHost }),
      );
    });
  const processPolls = () =>
    invoke.mock.calls.filter(([command]) => command === "resource_processes")
      .length;
  try {
    await render();
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(onPressureChange).toHaveBeenLastCalledWith(true);
    expect(document.querySelector(".approval-toast")).toBeNull();
    expect(
      document.querySelector('[aria-label="High resource usage"]'),
    ).toBeNull();
    expect(container.textContent).toBe("");
    expect(processPolls()).toBe(0);

    await render(footer);
    expect(footer.textContent).toContain("High usage");
    await act(async () => footer.querySelector("button")!.click());
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    await render();
    expect(document.querySelector('[role="dialog"]')).toBeNull();
    expect(footer.querySelector("button")).toBeNull();
    const polls = processPolls();
    await act(async () => vi.advanceTimersByTimeAsync(6_000));
    expect(processPolls()).toBe(polls);
    expect(document.querySelector(".approval-toast")).toBeNull();

    await render(footer);
    expect(footer.textContent).toContain("High usage");
    expect(document.querySelector('[role="dialog"]')).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    footer.remove();
  }
});

it("only lists processes when opened and stops a tool only after its button is clicked", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const session = {
    ...newSession("claude", "/repo"),
    id: "owned",
    title: "Build",
  };
  const tool = {
    pid: 42,
    identity: "42:123:456",
    sessionId: "owned",
    cwd: "/repo/tree",
    command: "cargo build",
    cpuPercent: 150,
    memoryBytes: 1024,
    agent: false,
  };
  const other = { ...tool, pid: 43, identity: "43:124:456", command: "rustc" };
  const agent = {
    ...tool,
    pid: 41,
    identity: "41:122:456",
    command: "claude",
    agent: true,
  };
  let rows = [tool, other, agent];
  let cpuPercent = 95;
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage") return { cpuPercent, memoryPressure: 1 };
    if (command === "resource_processes") return rows;
    if (command === "resource_idle_sessions") return [];
    if (command === "resource_stop_tool") return;
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container);
  document.body.append(chipHost);
  const root = createRoot(container);
  const onStopAgent = vi.fn();
  const onStopSession = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [session] },
          onStopAgent,
          onStopSession,
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    expect(chipHost.textContent).toContain("High usage");
    expect(
      invoke.mock.calls.some(([command]) => command !== "resource_usage"),
    ).toBe(false);
    await act(async () => chipHost.querySelector("button")!.click());
    expect(document.querySelectorAll("[data-resource-session]")).toHaveLength(
      1,
    );
    expect(document.querySelector("details")?.open).toBe(false);
    expect(document.querySelector("summary")?.textContent).toContain(
      "3 processes",
    );
    expect(document.body.textContent).not.toContain("UI stall time");
    await act(async () => document.querySelector("summary")!.click());
    expect(document.body.textContent).toContain("cargo build");
    const stop = [...document.querySelectorAll("button")].find(
      (button) =>
        button.getAttribute("aria-label") ===
        "Stop build/tool for Build (PID 42)",
    )!;
    rows = [{ ...other, cpuPercent: 180 }, { ...tool, cpuPercent: 10 }, agent];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    const controls = [...document.querySelectorAll("button")].filter((button) =>
      button.getAttribute("aria-label")?.startsWith("Stop build/tool"),
    );
    expect(controls[0]).toBe(stop);
    expect(controls[1].getAttribute("aria-label")).toContain("PID 43");
    expect(document.body.textContent).toContain("10% CPU");
    await act(async () => stop.click());
    expect(invoke).toHaveBeenCalledWith("resource_stop_tool", {
      pid: 42,
      identity: "42:123:456",
    });
    expect(onStopAgent).not.toHaveBeenCalled();
    expect(onStopSession).not.toHaveBeenCalled();
    const stopAgent = document.querySelector<HTMLButtonElement>(
      '[aria-label="Stop agent for Build (PID 41)"]',
    )!;
    await act(async () => stopAgent.click());
    expect(onStopAgent).toHaveBeenCalledExactlyOnceWith("owned");
    expect(onStopSession).not.toHaveBeenCalled();
    const stopSession = document.querySelector<HTMLButtonElement>(
      '[aria-label="Stop session Build"]',
    )!;
    let finishStop!: () => void;
    onStopSession.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finishStop = resolve;
        }),
    );
    await act(async () => stopSession.click());
    expect(onStopSession).toHaveBeenCalledExactlyOnceWith("owned");
    expect(stopSession.disabled).toBe(true);
    expect(stopSession.textContent).toContain("Stopping…");
    await act(async () => finishStop());
    expect(stopSession.disabled).toBe(false);

    onStopSession.mockRejectedValueOnce(new Error("stop failed"));
    await act(async () => stopSession.click());
    expect(document.querySelector('[role="alert"]')?.textContent).toContain(
      "Couldn't stop this work",
    );
    expect(stopSession.disabled).toBe(false);

    cpuPercent = 10;
    await act(async () => vi.advanceTimersByTimeAsync(18_000));
    expect(document.body.textContent).toContain("Usage is back to normal");
    expect(document.querySelector('[role="dialog"]')).not.toBeNull();
    expect(chipHost.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("surfaces idle agent sessions in the footer and closes them on click", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let idleRows = [
    {
      pid: 201,
      identity: "201:100:0",
      account: "main",
      name: "panoptic-a1",
      cwd: "/Users/clupa/Documents/projects/upwork/panoptic",
      idleMs: 8 * 3_600_000,
      memoryBytes: 600 * 1024 * 1024,
      sessionCount: 1,
      ownedByMonocode: false,
      monocodeSessionId: null,
    },
    {
      pid: 202,
      identity: "202:100:0",
      account: "cx",
      name: "monocode-b2",
      cwd: "/Users/clupa/Documents/projects/monocode",
      idleMs: 7 * 3_600_000,
      memoryBytes: 500 * 1024 * 1024,
      sessionCount: 1,
      ownedByMonocode: false,
      monocodeSessionId: null,
    },
    {
      pid: 203,
      identity: "203:100:0",
      account: "agy",
      name: "brain-c3",
      cwd: "/Users/clupa/Documents/Obsidian/brain",
      idleMs: 6 * 3_600_000,
      memoryBytes: 400 * 1024 * 1024,
      sessionCount: 1,
      ownedByMonocode: false,
      monocodeSessionId: null,
    },
  ];
  invoke.mockImplementation(
    async (command: string, args?: Record<string, unknown>) => {
      if (command === "resource_usage") {
        return {
          cpuPercent: 15,
          memoryPressure: 1,
          swapUsedPercent: 60,
          idleSessionsCount: idleRows.length,
          idleSessionsBytes: idleRows.reduce(
            (sum, row) => sum + row.memoryBytes,
            0,
          ),
        };
      }
      if (command === "resource_processes") return [];
      if (command === "resource_idle_sessions") {
        return idleRows;
      }
      if (command === "resource_close_idle_sessions") {
        const targets = args?.targets as
          { pid: number; identity: string }[] | null;
        if (targets?.length) {
          const ids = new Set(targets.map((t) => t.identity));
          const removed = idleRows.filter((row) => ids.has(row.identity));
          idleRows = idleRows.filter((row) => !ids.has(row.identity));
          return {
            closed: removed.length,
            skipped: 0,
            freedBytes: removed.reduce((sum, row) => sum + row.memoryBytes, 0),
            errors: [],
          };
        }
        const freedBytes = idleRows.reduce(
          (sum, row) => sum + row.memoryBytes,
          0,
        );
        const closed = idleRows.length;
        idleRows = [];
        return { closed, skipped: 0, freedBytes, errors: [] };
      }
      throw new Error(command);
    },
  );
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  const onPressureChange = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [] },
          onStopAgent: vi.fn(),
          onStopSession: vi.fn(),
          onPressureChange,
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(3_500));
    expect(onPressureChange).not.toHaveBeenCalledWith(true);
    expect(chipHost.textContent).toContain("3 idle · 1.5 GB");
    expect(
      invoke.mock.calls.some(([command]) => command !== "resource_usage"),
    ).toBe(false);

    await act(async () => chipHost.querySelector("button")!.click());
    expect(invoke).toHaveBeenCalledWith("resource_idle_sessions", {
      minIdleHours: 6,
    });
    expect(document.querySelectorAll("[data-idle-session]")).toHaveLength(3);

    const closeOne = document.querySelector<HTMLButtonElement>(
      '[aria-label="Close idle session panoptic-a1 (PID 201)"]',
    )!;
    await act(async () => closeOne.click());
    expect(invoke).toHaveBeenCalledWith("resource_close_idle_sessions", {
      minIdleHours: 6,
      targets: [{ pid: 201, identity: "201:100:0" }],
    });
    expect(document.querySelectorAll("[data-idle-session]")).toHaveLength(2);
    expect(document.body.textContent).toContain("Asked 1 idle session to exit");

    const closeAll = document.querySelector<HTMLButtonElement>(
      '[aria-label="Close all idle sessions (6h+)"]',
    )!;
    await act(async () => closeAll.click());
    expect(invoke).toHaveBeenCalledWith("resource_close_idle_sessions", {
      minIdleHours: 6,
      targets: [
        { pid: 202, identity: "202:100:0" },
        { pid: 203, identity: "203:100:0" },
      ],
    });
    expect(document.querySelectorAll("[data-idle-session]")).toHaveLength(0);
    expect(document.body.textContent).toContain(
      "Asked 2 idle sessions to exit",
    );
    expect(chipHost.querySelector("button")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("shows idle refresh errors and disables close controls until refresh succeeds", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let failIdleFetch = true;
  const idleRow = {
    pid: 301,
    identity: "301:100:0",
    account: "main",
    name: "panoptic-z9",
    cwd: "/Users/clupa/Documents/projects/upwork/panoptic",
    idleMs: 7 * 3_600_000,
    memoryBytes: 700 * 1024 * 1024,
    sessionCount: 1,
    ownedByMonocode: false,
    monocodeSessionId: null,
  };
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage") {
      return {
        cpuPercent: 10,
        memoryPressure: 1,
        swapUsedPercent: 40,
        idleSessionsCount: 1,
        idleSessionsBytes: idleRow.memoryBytes,
      };
    }
    if (command === "resource_processes") return [];
    if (command === "resource_idle_sessions") {
      if (failIdleFetch) throw new Error("ps failed");
      return [idleRow];
    }
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [] },
          onStopAgent: vi.fn(),
          onStopSession: vi.fn(),
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(3_500));
    await act(async () => chipHost.querySelector("button")!.click());
    expect(document.body.textContent).toContain(
      "Couldn't refresh idle sessions",
    );
    expect(document.body.textContent).not.toContain("No sessions idle");

    // Next refresh succeeds: controls become enabled.
    failIdleFetch = false;
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(document.body.textContent).not.toContain(
      "Couldn't refresh idle sessions",
    );
    const closeAll = document.querySelector<HTMLButtonElement>(
      '[aria-label="Close all idle sessions (6h+)"]',
    )!;
    const closeRow = document.querySelector<HTMLButtonElement>(
      '[aria-label="Close idle session panoptic-z9 (PID 301)"]',
    )!;
    expect(closeAll.disabled).toBe(false);
    expect(closeRow.disabled).toBe(false);

    // Subsequent refresh failure disables close buttons on stale rows.
    failIdleFetch = true;
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(document.body.textContent).toContain(
      "Couldn't refresh idle sessions",
    );
    expect(closeAll.disabled).toBe(true);
    expect(closeRow.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("disables close controls while a newly selected idle threshold is refreshing", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const row6h = {
    pid: 401,
    identity: "401:100:0",
    account: "main",
    name: "old-a1",
    cwd: "/repo/a",
    idleMs: 8 * 3_600_000,
    memoryBytes: 600 * 1024 * 1024,
    sessionCount: 1,
    ownedByMonocode: false,
    monocodeSessionId: null,
  };
  const row1h = {
    pid: 402,
    identity: "402:100:0",
    account: "cx",
    name: "recent-b2",
    cwd: "/repo/b",
    idleMs: 2 * 3_600_000,
    memoryBytes: 300 * 1024 * 1024,
    sessionCount: 1,
    ownedByMonocode: false,
    monocodeSessionId: null,
  };
  let resolve1h!: (rows: (typeof row6h)[]) => void;
  invoke.mockImplementation(
    async (command: string, args?: Record<string, unknown>) => {
      if (command === "resource_usage") {
        return {
          cpuPercent: 10,
          memoryPressure: 1,
          swapUsedPercent: 40,
          idleSessionsCount: 1,
          idleSessionsBytes: row6h.memoryBytes,
        };
      }
      if (command === "resource_processes") return [];
      if (command === "resource_idle_sessions") {
        if (args?.minIdleHours === 1) {
          return new Promise((resolve) => {
            resolve1h = resolve;
          });
        }
        return [row6h];
      }
      throw new Error(command);
    },
  );
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [] },
          onStopAgent: vi.fn(),
          onStopSession: vi.fn(),
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(3_500));
    await act(async () => chipHost.querySelector("button")!.click());
    const select = document.querySelector<HTMLSelectElement>(
      '[aria-label="Idle session threshold"]',
    )!;
    expect(
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Close all idle sessions (6h+)"]',
      )!.disabled,
    ).toBe(false);

    // Switching threshold to 1h disables close controls until the 1h list finishes loading.
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(
        HTMLSelectElement.prototype,
        "value",
      )!.set!;
      setter.call(select, "1");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Close all idle sessions (1h+)"]',
      )!.disabled,
    ).toBe(true);
    expect(
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Close idle session old-a1 (PID 401)"]',
      )!.disabled,
    ).toBe(true);

    await act(async () => resolve1h([row6h, row1h]));
    expect(
      document.querySelector<HTMLButtonElement>(
        '[aria-label="Close all idle sessions (1h+)"]',
      )!.disabled,
    ).toBe(false);
    expect(document.querySelectorAll("[data-idle-session]")).toHaveLength(2);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("suggests the busiest work to stop when CPU is high", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const busy = {
    ...newSession("claude", "/repo"),
    id: "busy",
    title: "Lag fix",
  };
  const calm = { ...newSession("claude", "/repo"), id: "calm", title: "Docs" };
  const row = {
    pid: 1,
    identity: "1:1:1",
    sessionId: "calm",
    cwd: "/repo",
    command: "claude",
    cpuPercent: 4,
    memoryBytes: 300 * 1024 * 1024,
    agent: true,
  };
  let rows = [
    row,
    { ...row, pid: 2, identity: "2:1:1", sessionId: "busy", cpuPercent: 30 },
    {
      ...row,
      pid: 3,
      identity: "3:1:1",
      sessionId: "busy",
      command: "/usr/local/bin/node vite build",
      cpuPercent: 210,
      agent: false,
    },
  ];
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage")
      return { cpuPercent: 95, memoryPressure: 1 };
    if (command === "resource_processes") return rows;
    if (command === "resource_idle_sessions") return [];
    if (command === "resource_stop_tool") return;
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  const onStopSession = vi.fn();
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [busy, calm] },
          onStopAgent: vi.fn(),
          onStopSession,
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => chipHost.querySelector("button")!.click());
    const suggestions = document.querySelectorAll("[data-stop-suggestion]");
    expect(suggestions).toHaveLength(1);
    expect(suggestions[0].textContent).toContain("Stop node in Lag fix");
    expect(suggestions[0].textContent).toContain("210% CPU");
    // Busiest session is listed first, with its CPU on the summary line.
    const listed = document.querySelectorAll("[data-resource-session]");
    expect(listed[0].getAttribute("data-resource-session")).toBe("busy");
    expect(listed[0].querySelector("summary")?.textContent).toContain(
      "240% CPU",
    );
    // An empty idle picker sits under the running list, not above it.
    const idle = document.querySelector("[data-idle-sessions-section]")!;
    expect(
      listed[0].compareDocumentPosition(idle) &
        Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
    await act(async () =>
      document
        .querySelector<HTMLButtonElement>(
          '[aria-label="Stop suggested tool in Lag fix (PID 3)"]',
        )!
        .click(),
    );
    expect(invoke).toHaveBeenCalledWith("resource_stop_tool", {
      pid: 3,
      identity: "3:1:1",
    });
    expect(onStopSession).not.toHaveBeenCalled();

    rows = [row, { ...row, pid: 2, identity: "2:1:1", sessionId: "busy" }];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(
      document.querySelector("[data-stop-suggestion-ended]")?.textContent,
    ).toContain("Stopped");
    expect(
      document.querySelector("[data-stop-suggestions-none]")?.textContent,
    ).toContain("Other apps may be the main load");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("keeps suggested stops in place while their CPU ranking changes", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const a = { ...newSession("claude", "/repo"), id: "a", title: "Alpha" };
  const b = { ...newSession("claude", "/repo"), id: "b", title: "Beta" };
  const agent = (sessionId: string, cpuPercent: number) => ({
    pid: sessionId === "a" ? 1 : 2,
    identity: `${sessionId}:1:1`,
    sessionId,
    cwd: "/repo",
    command: "claude",
    cpuPercent,
    memoryBytes: 1024,
    agent: true,
  });
  let rows = [agent("a", 90), agent("b", 40)];
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage")
      return { cpuPercent: 95, memoryPressure: 1 };
    if (command === "resource_processes") return rows;
    if (command === "resource_idle_sessions") return [];
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  const onStopSession = vi.fn();
  const sessions = { current: [a, b] };
  const order = () =>
    [...document.querySelectorAll("[data-stop-suggestion] button")].map(
      (button) => button.getAttribute("aria-label"),
    );
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions,
          onStopAgent: vi.fn(),
          onStopSession,
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => chipHost.querySelector("button")!.click());
    expect(order()).toEqual([
      "Stop suggested session Alpha",
      "Stop suggested session Beta",
    ]);
    const first = document.querySelector<HTMLButtonElement>(
      "[data-stop-suggestion] button",
    )!;
    rows = [agent("a", 30), agent("b", 300)];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(order()).toEqual([
      "Stop suggested session Alpha",
      "Stop suggested session Beta",
    ]);
    await act(async () => first.click());
    expect(onStopSession).toHaveBeenCalledExactlyOnceWith("a");
    // A session closed in the app can't be stopped from its old row.
    sessions.current = [a];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    const gone = document.querySelectorAll<HTMLElement>(
      "[data-stop-suggestion-ended]",
    );
    expect(gone).toHaveLength(1);
    expect(gone[0].querySelector("button")!.disabled).toBe(true);
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("keeps a suggestion in its place after its CPU drops, until its work ends", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const a = { ...newSession("claude", "/repo"), id: "a", title: "Alpha" };
  const b = { ...newSession("claude", "/repo"), id: "b", title: "Beta" };
  const agent = (sessionId: string, cpuPercent: number) => ({
    pid: sessionId === "a" ? 1 : 2,
    identity: `${sessionId}:1:1`,
    sessionId,
    cwd: "/repo",
    command: "claude",
    cpuPercent,
    memoryBytes: 1024,
    agent: true,
  });
  let rows = [agent("a", 90), agent("b", 40)];
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage")
      return { cpuPercent: 95, memoryPressure: 1 };
    if (command === "resource_processes") return rows;
    if (command === "resource_idle_sessions") return [];
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  const order = () =>
    [...document.querySelectorAll("[data-stop-suggestion] button")].map(
      (button) => button.getAttribute("aria-label"),
    );
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: [a, b] },
          onStopAgent: vi.fn(),
          onStopSession: vi.fn(),
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => chipHost.querySelector("button")!.click());
    rows = [agent("a", 2), agent("b", 40)];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(order()).toEqual([
      "Stop suggested session Alpha",
      "Stop suggested session Beta",
    ]);
    expect(
      document.querySelector("[data-stop-suggestion]")?.textContent,
    ).toContain("2% CPU");
    rows = [agent("b", 40)];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    // The ended one holds its place, so Beta's Stop never slides up.
    expect(order()).toEqual([
      "Stop suggested session Alpha",
      "Stop suggested session Beta",
    ]);
    const ended = document.querySelector<HTMLElement>(
      "[data-stop-suggestion-ended]",
    )!;
    expect(ended.textContent).toContain("Stopped");
    expect(ended.querySelector("button")!.disabled).toBe(true);
    // New work in the ended session doesn't bring its old Stop back.
    rows = [agent("a", 200), agent("b", 40)];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    expect(
      document.querySelector<HTMLElement>("[data-stop-suggestion-ended]")
        ?.textContent,
    ).toContain("Stopped");
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

it("still suggests newly busy work after earlier suggestions have ended", async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const ids = ["a", "b", "c"];
  const sessions = ids.map((id) => ({
    ...newSession("claude", "/repo"),
    id,
    title: id.toUpperCase(),
  }));
  const agent = (sessionId: string, cpuPercent: number) => ({
    pid: ids.indexOf(sessionId) + 1,
    identity: `${sessionId}:1:1`,
    sessionId,
    cwd: "/repo",
    command: "claude",
    cpuPercent,
    memoryBytes: 1024,
    agent: true,
  });
  let rows = [agent("a", 90), agent("b", 80), agent("c", 1)];
  invoke.mockImplementation(async (command: string) => {
    if (command === "resource_usage")
      return { cpuPercent: 95, memoryPressure: 1 };
    if (command === "resource_processes") return rows;
    if (command === "resource_idle_sessions") return [];
    throw new Error(command);
  });
  const container = document.createElement("div");
  const chipHost = document.createElement("span");
  document.body.append(container, chipHost);
  const root = createRoot(container);
  try {
    await act(async () =>
      root.render(
        createElement(ResourcePressureNotice, {
          sessions: { current: sessions },
          onStopAgent: vi.fn(),
          onStopSession: vi.fn(),
          chipHost,
        }),
      ),
    );
    await act(async () => vi.advanceTimersByTimeAsync(10_000));
    await act(async () => chipHost.querySelector("button")!.click());
    rows = [agent("c", 120)];
    await act(async () => vi.advanceTimersByTimeAsync(3_000));
    const labels = [
      ...document.querySelectorAll("[data-stop-suggestion] button"),
    ].map((button) => button.getAttribute("aria-label"));
    expect(labels).toEqual([
      "Stop suggested session A",
      "Stop suggested session B",
      "Stop suggested session C",
    ]);
    expect(
      document.querySelectorAll("[data-stop-suggestion-ended]"),
    ).toHaveLength(2);
    expect(document.querySelector("[data-stop-suggestions-none]")).toBeNull();
  } finally {
    await act(async () => root.unmount());
    container.remove();
    chipHost.remove();
  }
});

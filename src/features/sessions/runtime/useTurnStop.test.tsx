// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as harness from "../../../integrations/harness";
import * as git from "../../../platform/tauri/fs";
import { orchestrator } from "../../orchestration/model/orchestration";
import * as checkpoint from "../model/checkpoint";
import { newSession, type Session } from "../model/session";
import { ensureRuntime, resetRuntimes, runtimeFor, type AppTurnHooks } from "./appRuntimes";
import { useLocalTurnCancel, useReleaseMovedRuntime, useTurnStop } from "./useTurnStop";

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(git, "notifyGitChanged").mockImplementation(() => {});
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  resetRuntimes();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function runtimeHooks(): AppTurnHooks {
  return {
    startTurn: vi.fn(),
    steerTurn: vi.fn(),
    cancelTurn: vi.fn(),
    killTurn: vi.fn(),
    respondApproval: vi.fn(),
    respondQuestion: vi.fn(),
    changed: vi.fn(),
  };
}

function mount(session = newSession("codex", "/project")) {
  const sessionsRef = { current: [session] };
  const setSessions = (update: React.SetStateAction<Session[]>) => {
    sessionsRef.current = typeof update === "function" ? update(sessionsRef.current) : update;
  };
  const turnGen = { current: new Map<string, number>() };
  const movingChats = { current: new Set<string>() };
  const moveHolds = { current: new Set<string>() };
  const outgoingStops = { current: new Map<string, Promise<void>>() };
  const leaveOutgoingRuntime = { current: (s: Session) => s };
  const setQueueDispatchVersion = vi.fn();
  const onStopRef: Parameters<typeof useTurnStop>[0]["onStopRef"] = { current: null };
  const noteEffortStop = vi.fn();
  const cancel = vi.spyOn(harness, "cancelHarnessTurn").mockResolvedValue(undefined);
  const kill = vi.spyOn(harness, "stopHarnessSession").mockResolvedValue(undefined);
  let local!: ReturnType<typeof useLocalTurnCancel>;
  let stop!: ReturnType<typeof useTurnStop>;
  let release!: ReturnType<typeof useReleaseMovedRuntime>;
  function Tree() {
    local = useLocalTurnCancel({
      sessionsRef,
      setSessions,
      turnGen,
      flushHarnessEvents: vi.fn(),
      movingChats,
      postHandbackRef: { current: vi.fn() },
      late: () => ({ nudgeWorkspace: vi.fn() }),
    });
    stop = useTurnStop({
      sessionsRef,
      movingChats,
      moveHolds,
      stoppingToMove: { current: false },
      noteEffortStop,
      cancelLocalTurn: local.cancelLocalTurn,
      onStopRef,
    });
    release = useReleaseMovedRuntime({
      sessions: sessionsRef.current,
      sessionsRef,
      setSessions,
      setQueueDispatchVersion,
      moveHolds,
      outgoingStops,
      leaveOutgoingRuntime,
    });
    return null;
  }
  act(() => root.render(<Tree />));
  return {
    ...local, ...stop, ...release, session, sessionsRef, turnGen, movingChats, moveHolds,
    outgoingStops, leaveOutgoingRuntime, setQueueDispatchVersion, onStopRef, noteEffortStop,
    cancel, kill,
  };
}

describe("useLocalTurnCancel", () => {
  it("invalidates the running turn and keeps follow-ups paused through a usage limit", async () => {
    const app = mount();
    const { id } = app.session;
    app.session.busy = true;
    app.session.queuedMessages = [{ id: "q", text: "next", attachments: [] }];
    app.session.usageLimit = {};
    await app.cancelLocalTurn(id, true);
    expect(app.turnGen.current.get(id)).toBe(1);
    expect(app.cancel).toHaveBeenCalledWith("codex", id);
    expect(app.kill).toHaveBeenCalledAfter(app.cancel);
    expect(app.sessionsRef.current[0]).toMatchObject({
      busy: false,
      queueStatus: "paused",
      queueStopped: true,
      usageLimit: { queueWasPaused: true },
    });
  });

  it("answers the interrupt before the runtime kill but keeps the checkpoint pending", async () => {
    const app = mount();
    const { id } = app.session;
    let confirm!: () => void;
    const killed = new Promise<void>((resolve) => { confirm = resolve; });
    vi.spyOn(checkpoint, "finishSessionTurn").mockImplementation(async (_id, _cwd, options) => {
      await options?.after;
    });
    await app.cancelLocalTurn(id, false, killed);
    expect(app.kill).not.toHaveBeenCalled();
    const pending = app.localCancels.current.get(id);
    expect(pending).toBeDefined();
    confirm();
    await pending;
    expect(app.localCancels.current.has(id)).toBe(false);
  });
});

describe("useTurnStop", () => {
  it("installs Stop on the ref and lets the orchestrator stop a managed session", () => {
    const app = mount();
    const { id } = app.session;
    app.movingChats.current.add(id);
    app.moveHolds.current.add(id);
    const stopping = Promise.resolve();
    vi.spyOn(orchestrator, "stopForSession").mockReturnValue(stopping);
    expect(app.onStopRef.current).toBe(app.stopTurn);
    expect(app.onStopRef.current?.(id)).toBe(stopping);
    expect(app.noteEffortStop).toHaveBeenCalledWith(id);
    expect(app.movingChats.current.has(id)).toBe(false);
    expect(app.moveHolds.current.has(id)).toBe(false);
    expect(app.cancel).not.toHaveBeenCalled();
  });

  it("routes a managed Stop directly to the running chat's runtime", async () => {
    const app = mount();
    const runtime = ensureRuntime(app.session, runtimeHooks);
    const dispatch = vi.spyOn(runtime, "dispatch");
    const stopRun = vi.spyOn(orchestrator, "stopForSession");
    await app.onStop(app.session.id, true);
    expect(dispatch).toHaveBeenCalledWith({ type: "stop" });
    expect(stopRun).not.toHaveBeenCalled();
    expect(app.cancel).not.toHaveBeenCalled();
  });
});

describe("useReleaseMovedRuntime", () => {
  it("reclaims a moved runtime's queue just once before disposing it", async () => {
    const old = newSession("codex", "/project");
    old.queuedMessages = [{ id: "old", text: "held", attachments: [] }];
    ensureRuntime(old, runtimeHooks);
    const app = mount({ ...old, harness: "claude", queuedMessages: undefined });
    app.releaseMovedRuntime(old.id);
    expect(app.sessionsRef.current[0].queuedMessages).toEqual(old.queuedMessages);
    expect(app.sessionsRef.current[0].queueStatus).toBe("paused");
    expect(app.setQueueDispatchVersion).toHaveBeenCalledOnce();
    await Promise.resolve();
    expect(runtimeFor(old.id)).toBeUndefined();
  });

  it("retires an outgoing runtime on send and waits for an earlier stop too", async () => {
    const app = mount();
    const { id } = app.session;
    const runtime = ensureRuntime(app.session, runtimeHooks);
    const dispatch = vi.spyOn(runtime, "dispatch");
    let finish!: () => void;
    const earlier = new Promise<void>((resolve) => { finish = resolve; });
    app.outgoingStops.current.set(id, earlier);
    const next = app.leaveOutgoingRuntime.current({ ...app.session, busy: true });
    expect(next.busy).toBe(false);
    expect(dispatch).toHaveBeenCalledWith({ type: "stop" });
    expect(runtimeFor(id)).toBeUndefined();
    const pending = app.outgoingStops.current.get(id);
    expect(pending).toBeDefined();
    expect(pending).not.toBe(earlier);
    finish();
    await pending;
    expect(app.outgoingStops.current.has(id)).toBe(false);
  });
});

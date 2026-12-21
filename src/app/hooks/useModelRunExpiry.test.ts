// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../features/sessions/model/session";
import { applyHarnessEvents } from "../../integrations/harness/core/apply";
import { sessionActivity } from "../model/sessionActivity";
import { useModelRunExpiry } from "./useModelRunExpiry";

let root: Root;
let sessions: Session[];
let pruned: string[];

function chat(id: string, ...expiries: number[]): Session {
  return {
    ...newSession("claude", "/repo"),
    id,
    modelRuns: expiries.map((expiresAt, i) => ({
      id: String(i), route: "codex", task: "review", startedAt: 0, expiresAt,
    })),
  };
}

function Probe() {
  useModelRunExpiry(sessions, (id, op) => {
    pruned.push(id);
    sessions = sessions.map((session) => session.id === id
      ? applyHarnessEvents(session, [{ type: "modelRuns.op", op }])
      : session);
    root.render(createElement(Probe));
  });
  return null;
}

function render(...next: Session[]) {
  sessions = next;
  act(() => root.render(createElement(Probe)));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers({ now: 0, toFake: ["Date", "setTimeout", "clearTimeout"] });
  root = createRoot(document.createElement("div"));
  pruned = [];
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("model run expiry", () => {
  it("prunes a silent run from state at the deadline and leaves no timer", () => {
    render(chat("a", 100));
    act(() => { vi.advanceTimersByTime(99); });
    expect(sessionActivity(sessions, Date.now()).workingIds.has("a")).toBe(true);
    expect(pruned).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(pruned).toEqual(["a"]);
    expect(sessions[0].modelRuns).toBeUndefined();
    expect(sessionActivity(sessions, Date.now()).workingIds.size).toBe(0);
    expect(vi.getTimerCount()).toBe(0);
  });

  it("uses one timer, reads all sessions due together and re-arms for the next run", () => {
    render(chat("a", 100, 300));
    render(chat("a", 100, 300), chat("b", 100), chat("c", 400));
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(100); });
    expect(pruned).toEqual(["a", "b"]);
    expect(sessions[0].modelRuns?.map((run) => run.expiresAt)).toEqual([300]);
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(200); });
    expect(pruned).toEqual(["a", "b", "a"]);
    expect(vi.getTimerCount()).toBe(1);
    render();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("replaces the deadline when a run is refreshed or an earlier one arrives", () => {
    render(chat("a", 100));
    render(chat("a", 300));
    render(chat("a", 300), chat("b", 200));
    act(() => { vi.advanceTimersByTime(199); });
    expect(pruned).toEqual([]);
    act(() => { vi.advanceTimersByTime(1); });
    expect(pruned).toEqual(["b"]);
    expect(vi.getTimerCount()).toBe(1);
  });

  it("still reaches the next deadline when the first prune causes no render", () => {
    const prune = vi.fn();
    function NoUpdate() {
      useModelRunExpiry([chat("gone", 100), chat("later", 200)], prune);
      return null;
    }
    act(() => root.render(createElement(NoUpdate)));
    act(() => { vi.advanceTimersByTime(100); });
    expect(vi.getTimerCount()).toBe(1);
    act(() => { vi.advanceTimersByTime(100); });
    expect(prune).toHaveBeenCalledWith("later", { action: "prune" });
    expect(vi.getTimerCount()).toBe(0);
  });
});

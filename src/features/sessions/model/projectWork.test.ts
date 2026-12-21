// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { LiveAgent } from "./liveAgents";
import {
  NO_PROJECT_WORK,
  projectWork,
  projectWorkLabel,
  projectWorkLines,
  publishProjectWork,
  useProjectWork,
  type ProjectWork,
} from "./projectWork";

function chat(id: string, patch: Partial<LiveAgent> = {}): LiveAgent {
  return {
    id,
    cwd: "/repo",
    title: id,
    harness: "claude",
    activity: "Working",
    needsApproval: false,
    done: false,
    ...patch,
  };
}

afterEach(() => {
  publishProjectWork([]);
  vi.unstubAllGlobals();
});

it("counts each chat once and keeps the published order within its project", () => {
  const needs = chat("ask", { needsApproval: true });
  const working = chat("edit", { cwd: "/repo/" });
  const other = chat("review", { cwd: "/repo-worktrees/feature/" });
  const done = chat("test", { done: true });
  const agents = [needs, other, working, done];
  expect(projectWork(agents, "/repo")).toEqual({
    working: 1, needs: 1, done: 1, chats: [needs, working, done],
  });
  expect(projectWork(agents, "/repo-worktrees/feature")).toEqual({
    working: 1, needs: 0, done: 0, chats: [other],
  });
  expect(projectWork(agents, "/repo-worktrees")).toBe(NO_PROJECT_WORK);
  expect(projectWork([chat("win", { cwd: "C:\\Repo" })], "c:/repo/").working).toBe(1);
});

it("keeps the snapshot and skips renders until this project's chats change", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const renders: ProjectWork[] = [];
  function Probe() {
    renders.push(useProjectWork("/repo/"));
    return null;
  }
  const first = chat("edit");
  const other = chat("review", { cwd: "/other" });
  try {
    act(() => root.render(createElement(Probe)));
    expect(renders[0]).toBe(NO_PROJECT_WORK);
    act(() => publishProjectWork([first, other]));
    const snapshot = renders[1];
    expect(snapshot.chats).toEqual([first]);
    act(() => publishProjectWork([{ ...first }, { ...other }]));
    act(() => publishProjectWork([{ ...first }, { ...other, done: true }]));
    expect(renders).toHaveLength(2);
    act(() => root.render(createElement(Probe)));
    expect(renders[2]).toBe(snapshot);

    const updated = { ...first, activity: "Editing" };
    act(() => publishProjectWork([updated]));
    expect(renders[3]).not.toBe(snapshot);
    expect(renders[3].chats).toEqual([updated]);
    act(() => publishProjectWork([{ ...updated, cwd: "/other" }]));
    expect(renders[4]).toBe(NO_PROJECT_WORK);
  } finally {
    act(() => root.unmount());
  }
});

it("formats chat activity, elapsed time, and finished durations when present", () => {
  const work = projectWork([
    chat("Release", { needsApproval: true, activity: "Which tag?", startedAt: 0 }),
    chat("Tests", { activity: "Running", startedAt: 0 }),
    chat("Lint", { startedAt: 70_000 }),
    chat("Docs"),
    chat("Build", { done: true, durationMs: 3_720_000 }),
    chat("Review", { done: true }),
  ], "/repo");
  expect(projectWorkLines(work, 72_000)).toEqual([
    "Needs you: Release · Which tag?",
    "Working: Tests · Running · 1m 12s",
    "Working: Lint · 2s",
    "Working: Docs",
    "Done: Build · 1h 2m",
    "Done: Review",
  ]);
});

it("limits the tooltip to six chats by default and counts only omitted chats", () => {
  const work = projectWork(Array.from({ length: 8 }, (_, i) => chat(String(i))), "/repo");
  const lines = projectWorkLines(work, 0);
  expect(lines).toHaveLength(7);
  expect(lines[6]).toBe("2 more");
  expect(projectWorkLines(work, 0, 1)).toEqual(["Working: 0", "7 more"]);
  expect(projectWorkLines(NO_PROJECT_WORK, 0)).toEqual([]);
});

it("names only nonzero counts, with the right verb for approvals", () => {
  expect(projectWorkLabel(NO_PROJECT_WORK)).toBe("");
  expect(projectWorkLabel({ ...NO_PROJECT_WORK, needs: 2 })).toBe("2 need you");
  expect(projectWorkLabel({ ...NO_PROJECT_WORK, working: 2, needs: 1, done: 1 }))
    .toBe("2 working, 1 needs you, 1 done");
});

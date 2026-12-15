// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { CLI_PROJECTS_SEEN_KEY, takeNewCliProjects } from "./cliProjects";
import type { HostProject } from "./protocol";

const project: HostProject = { id: "p1", cwd: "/code/demo", name: "demo", origin: "cli" };

beforeEach(() => localStorage.clear());
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it.each(["null", "{}", '["env:other", 3]'])("treats a malformed seen list %s as empty", (value) => {
  localStorage.setItem(CLI_PROJECTS_SEEN_KEY, value);
  expect(takeNewCliProjects("env", [project])).toHaveLength(1);
  expect(takeNewCliProjects("env", [project])).toHaveLength(0);
});

it("deduplicates one reply and saves only the newest 500 marks, once", () => {
  const previous = Array.from({ length: 500 }, (_, index) => `env:old-${index}`);
  localStorage.setItem(CLI_PROJECTS_SEEN_KEY, JSON.stringify(previous));
  const writes = vi.spyOn(localStorage, "setItem");
  expect(takeNewCliProjects("env", [project, project])).toHaveLength(1);
  const seenWrites = writes.mock.calls.filter(([key]) => key === CLI_PROJECTS_SEEN_KEY);
  expect(seenWrites).toHaveLength(1);
  expect(JSON.parse(seenWrites[0][1])).toEqual([...previous.slice(1), "env:p1"]);
});

it("logs unavailable storage and still returns the project", () => {
  const reason = new Error("storage unavailable");
  const debug = vi.spyOn(console, "debug").mockImplementation(() => {});
  vi.stubGlobal("localStorage", {
    getItem: () => { throw reason; },
    setItem: () => { throw reason; },
  });
  expect(takeNewCliProjects("env", [project])).toHaveLength(1);
  expect(debug).toHaveBeenCalledWith("[monocode] cli projects", reason);
});

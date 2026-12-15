// @vitest-environment happy-dom
// Slot 10 contract: engine projects the `monocode` CLI made join the rail once.
import { beforeEach, describe, expect, it } from "vitest";
import { CLI_PROJECTS_SEEN_KEY, takeNewCliProjects } from "./cliProjects";
import { remoteProjectFor, remoteProjectKey } from "./remoteProjects";
import type { HostProject } from "./protocol";

const ENV = "env-1";
const cli = (id: string, cwd: string): HostProject => ({ id, cwd, name: cwd.split("/").pop()!, origin: "cli", createdAt: 1 });

beforeEach(() => {
  localStorage.clear();
});

describe("takeNewCliProjects", () => {
  it("returns CLI-made projects once and remembers them as remote projects", () => {
    const projects = [cli("p1", "/Users/me/projects/demo"), { id: "p2", cwd: "/Users/me/other", name: "other" }];
    const first = takeNewCliProjects(ENV, projects);
    expect(first.map((project) => project.projectId)).toEqual(["p1"]);
    expect(first[0].key).toBe(remoteProjectKey(ENV, "/Users/me/projects/demo"));
    expect(remoteProjectFor(first[0].key)).toMatchObject({ projectId: "p1", environmentId: ENV });
    expect(takeNewCliProjects(ENV, projects)).toEqual([]);
  });

  it("does not bring back a project the user already took off the rail", () => {
    takeNewCliProjects(ENV, [cli("p1", "/a/demo")]);
    // The user removes it from the rail; the seen mark stays.
    expect(takeNewCliProjects(ENV, [cli("p1", "/a/demo"), cli("p3", "/a/next")]).map((p) => p.projectId))
      .toEqual(["p3"]);
  });

  it("keeps machines apart", () => {
    takeNewCliProjects(ENV, [cli("p1", "/a/demo")]);
    expect(takeNewCliProjects("env-2", [cli("p1", "/a/demo")])).toHaveLength(1);
  });

  it("survives a broken seen record", () => {
    localStorage.setItem(CLI_PROJECTS_SEEN_KEY, "{not json");
    expect(takeNewCliProjects(ENV, [cli("p1", "/a/demo")])).toHaveLength(1);
    expect(takeNewCliProjects(ENV, [cli("p1", "/a/demo")])).toHaveLength(0);
  });
});

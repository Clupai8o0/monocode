// @vitest-environment happy-dom
// Bug 5: one rail project per real folder; the local engine's sessions show
// under the local project.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { engineProjectForFolder, localFolderFor, mergeLocalEngineProjects, rememberRailProject, setLocalEngineEnvironment } from "./localEngineProjects";
import { remoteProjectKey } from "./remoteProjects";
import { loadRecents, rememberProject } from "../../projects/model/recents";
import { loadSessionFolders, saveSessionFolders } from "../../sessions/model/sessionFolders";
import type { HostProject } from "./protocol";

const ENV = "local-env";
const project = (id: string, cwd: string, origin?: "cli"): HostProject => ({
  id, cwd, name: cwd.split("/").pop()!, createdAt: 1, ...(origin ? { origin } : {}),
});
// A fake realpath: /link points at /real.
const canon = async (path: string) => path.replace(/\/+$/, "").replace(/^\/link(?=\/|$)/, "/real");

beforeEach(() => localStorage.clear());

describe("engineProjectForFolder", () => {
  it("matches a local folder to the engine project by realpath", async () => {
    const projects = [project("a", "/real/other"), project("b", "/real/demo")];
    expect((await engineProjectForFolder("/link/demo/", projects, canon))?.id).toBe("b");
    expect(await engineProjectForFolder("/real/none", projects, canon)).toBeUndefined();
  });
});

describe("mergeLocalEngineProjects", () => {
  it("adds a new CLI project as its local folder, not a remote:// entry", async () => {
    const added = await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    expect(added).toEqual(["/real/demo"]);
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/demo"]);
  });

  it("keeps one entry when the app already has the folder through a symlink", async () => {
    rememberProject("/link/demo");
    const added = await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    expect(added).toEqual([]);
    expect(loadRecents().map((r) => r.path)).toEqual(["/link/demo"]);
  });

  it("folds an old remote:// duplicate into the local entry", async () => {
    rememberProject("/real/demo");
    rememberProject(remoteProjectKey(ENV, "/real/demo"));
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/demo"]);
  });

  it("turns a lone remote:// entry into the local folder", async () => {
    rememberProject(remoteProjectKey(ENV, "/real/demo"));
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/demo"]);
  });

  const folder = (id: string, name: string, sessionIds: string[]) => ({ id, name, sessionIds, collapsed: false });

  it("keeps the old entry's session folders when the local folder had none", async () => {
    const key = remoteProjectKey(ENV, "/real/demo");
    rememberProject(key);
    saveSessionFolders(key, [folder("f1", "Work", ["s1"])]);
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    expect(loadSessionFolders("/real/demo").map((f) => f.name)).toEqual(["Work"]);
    expect(loadSessionFolders(key)).toEqual([]);
  });

  it("merges the old entry's session folders into the local ones", async () => {
    const key = remoteProjectKey(ENV, "/real/demo");
    rememberProject("/real/demo");
    rememberProject(key);
    saveSessionFolders("/real/demo", [folder("f1", "Work", ["s1"])]);
    saveSessionFolders(key, [folder("f2", "Work", ["s2"]), folder("f1", "Dup", ["s1", "s3"])]);
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    const merged = loadSessionFolders("/real/demo");
    expect(merged.map((f) => f.name)).toEqual(["Work", "Work 2"]);
    expect(merged.flatMap((f) => f.sessionIds).sort()).toEqual(["s1", "s2", "s3"]);
    expect(loadSessionFolders(key)).toEqual([]);
  });

  it("keeps a session in one folder when both sides list it in different folders", async () => {
    const key = remoteProjectKey(ENV, "/real/demo");
    rememberProject("/real/demo");
    rememberProject(key);
    saveSessionFolders("/real/demo", [folder("f1", "Work", ["s1"])]);
    saveSessionFolders(key, [folder("f2", "Old", ["s1", "s2"]), folder("f3", "Other", ["s2", "s3"])]);
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    const merged = loadSessionFolders("/real/demo");
    const ids = merged.flatMap((f) => f.sessionIds);
    expect(ids.sort()).toEqual(["s1", "s2", "s3"]);
    expect(merged.find((f) => f.id === "f1")?.sessionIds).toEqual(["s1"]);
    expect(merged.find((f) => f.id === "f2")?.sessionIds).toEqual(["s2"]);
    expect(merged.find((f) => f.id === "f3")?.sessionIds).toEqual(["s3"]);
  });

  it("adds a CLI project once", async () => {
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon);
    localStorage.removeItem("monocode.recentProjects");
    expect(await mergeLocalEngineProjects(ENV, [project("p", "/real/demo", "cli")], canon)).toEqual([]);
  });
});

describe("localFolderFor", () => {
  it("maps only the local engine's remote paths to the folder", () => {
    setLocalEngineEnvironment(ENV);
    expect(localFolderFor(remoteProjectKey(ENV, "/real/demo"))).toBe("/real/demo");
    expect(localFolderFor(remoteProjectKey("other", "/real/demo"))).toBe(remoteProjectKey("other", "/real/demo"));
    expect(localFolderFor("/real/demo")).toBe("/real/demo");
    setLocalEngineEnvironment(undefined);
  });
});

describe("rememberRailProject", () => {
  beforeEach(() => setLocalEngineEnvironment(ENV));
  afterEach(() => setLocalEngineEnvironment(undefined));

  it("keeps one entry when a chat started on the phone is opened", () => {
    rememberProject("/real/demo");
    const recents = rememberRailProject(remoteProjectKey(ENV, "/real/demo"));
    expect(recents.map((r) => r.path)).toEqual(["/real/demo"]);
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/demo"]);
  });

  it("uses the rail's own path when the folder was opened through a symlink", async () => {
    rememberProject("/link/demo");
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo")], canon);
    rememberRailProject(remoteProjectKey(ENV, "/real/demo"));
    expect(loadRecents().map((r) => r.path)).toEqual(["/link/demo"]);
  });

  it("folds into the symlinked entry when the chat was opened before the match", async () => {
    rememberProject("/link/early");
    rememberRailProject(remoteProjectKey(ENV, "/real/early"));
    await mergeLocalEngineProjects(ENV, [project("p", "/real/early")], canon);
    expect(loadRecents().map((r) => r.path)).toEqual(["/link/early"]);
  });

  it("keeps the session folders of a project first added by a phone chat", async () => {
    rememberRailProject(remoteProjectKey(ENV, "/real/alone"));
    saveSessionFolders("/real/alone", [{ id: "f1", name: "Work", sessionIds: ["s1"], collapsed: false }]);
    await mergeLocalEngineProjects(ENV, [project("p", "/real/alone")], canon);
    expect(loadSessionFolders("/real/alone").map((f) => f.name)).toEqual(["Work"]);
  });

  it("does not bring back an entry removed while folders are being matched", async () => {
    rememberProject("/link/gone");
    rememberRailProject(remoteProjectKey(ENV, "/real/gone"));
    await mergeLocalEngineProjects(ENV, [project("p", "/real/gone")], async (path) => {
      localStorage.setItem("monocode.recentProjects", JSON.stringify(
        loadRecents().filter((r) => r.path !== "/link/gone")));
      return canon(path);
    });
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/gone"]);
  });

  it("forgets the match of a folder the engine no longer lists", async () => {
    rememberProject("/link/old");
    await mergeLocalEngineProjects(ENV, [project("p", "/real/old")], canon);
    await mergeLocalEngineProjects(ENV, [], canon);
    expect(localFolderFor(remoteProjectKey(ENV, "/real/old"))).toBe("/real/old");
  });

  it("leaves two entries the user opened themselves alone", async () => {
    rememberProject("/link/both");
    rememberProject("/real/both");
    rememberRailProject(remoteProjectKey(ENV, "/real/both"));
    await mergeLocalEngineProjects(ENV, [project("p", "/real/both")], canon);
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/both", "/link/both"]);
  });

  it("knows this computer's engine at the next launch, before it answers", async () => {
    setLocalEngineEnvironment(undefined);
    setLocalEngineEnvironment(ENV);
    vi.resetModules();
    const fresh = await import("./localEngineProjects");
    expect(fresh.localFolderFor(remoteProjectKey(ENV, "/real/demo"))).toBe("/real/demo");
  });

  it("falls back to the engine's path once the symlinked entry is gone", async () => {
    rememberProject("/link/demo");
    await mergeLocalEngineProjects(ENV, [project("p", "/real/demo")], canon);
    localStorage.clear();
    rememberRailProject(remoteProjectKey(ENV, "/real/demo"));
    expect(loadRecents().map((r) => r.path)).toEqual(["/real/demo"]);
  });

  it("still gives a project on another machine its own entry", () => {
    const other = remoteProjectKey("other", "/real/demo");
    rememberProject("/real/demo");
    rememberRailProject(other);
    expect(loadRecents().map((r) => r.path)).toEqual([other, "/real/demo"]);
  });
});

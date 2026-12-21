import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveProjectRailSort } from "../../settings/model/settings";
import { loadProjectUse, markProjectsUsed, seedProjectUse } from "./projectUse";
import {
  archiveProject,
  collectRailProjects,
  forgetProject,
  loadArchivedProjects,
  loadPinnedProjects,
  loadProjectRailOrder,
  loadRecents,
  looksLikeProject,
  placeNewRailProjects,
  projectRailItems,
  projectRailSections,
  rememberProject,
  replaceArchivedProjects,
  replaceProjectPath,
  savePinnedProjects,
  saveProjectRailOrder,
  syncProjectRailOrder,
} from "./recents";

function mockLocalStorage() {
  const data = new Map<string, string>();
  const storage = {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => {
      data.set(key, value);
    },
    removeItem: (key: string) => {
      data.delete(key);
    },
    clear: () => {
      data.clear();
    },
    key: (index: number) => [...data.keys()][index] ?? null,
    get length() {
      return data.size;
    },
  };
  Object.defineProperty(globalThis, "localStorage", {
    value: storage,
    configurable: true,
  });
}

describe("looksLikeProject", () => {
  it("rejects the home directory so it is never indexed", () => {
    // Home arrives expanded from `default_cwd`. Walking it reaches
    // ~/Library, which makes macOS prompt for access to other apps' data.
    expect(looksLikeProject("/Users/me")).toBe(false);
    expect(looksLikeProject("/Users/me/")).toBe(false);
    expect(looksLikeProject("/home/me")).toBe(false);
    expect(looksLikeProject("C:/Users/me")).toBe(false);
    expect(looksLikeProject("C:\\Users\\me")).toBe(false);
    expect(looksLikeProject("~")).toBe(false);
  });

  it("rejects system roots and app bundles", () => {
    expect(looksLikeProject("/")).toBe(false);
    expect(looksLikeProject("")).toBe(false);
    expect(looksLikeProject("C:/")).toBe(false);
    expect(looksLikeProject("C:")).toBe(false);
    expect(looksLikeProject("/Applications/Some.app/Contents")).toBe(false);
  });

  it("accepts real projects, including ones directly under home", () => {
    expect(looksLikeProject("/Users/me/code/app")).toBe(true);
    expect(looksLikeProject("/Users/me/Desktop")).toBe(true);
    expect(looksLikeProject("/tmp/scratch")).toBe(true);
    expect(looksLikeProject("C:/Users/me/code/app")).toBe(true);
  });
});

describe("projectRailSections", () => {
  beforeEach(mockLocalStorage);

  it("keeps saved order for null and follows the setting when omitted", () => {
    const recents = ["/a", "/b", "/c"].map((path, openedAt) => ({ path, openedAt }));
    const order = ["/b", "/a", "/c"];
    markProjectsUsed(["/a"], 10);
    const paths = (use?: null) =>
      projectRailSections(recents, "/c", order, [], use).projects.map((p) => p.path);
    expect(paths(null)).toEqual(order);
    expect(paths()).toEqual(["/a", "/c", "/b"]);
    saveProjectRailSort("manual");
    expect(paths()).toEqual(order);
  });

  it("keeps saved order on ties and does not move the current project first", () => {
    const recents = [
      { path: "/tmp/current", openedAt: 2 },
      { path: "/tmp/older", openedAt: 1 },
    ];
    const { pinned, projects } = projectRailSections(
      recents,
      "/tmp/current/",
      ["/tmp/older", "/tmp/current"],
      [],
      { "/tmp/older": 3, "/tmp/current": 3 },
    );
    expect([...pinned, ...projects].map((item) => item.path)).toEqual([
      "/tmp/older",
      "/tmp/current",
    ]);
  });

  it("keeps pins in saved order and falls back to openedAt for unstamped projects", () => {
    const recents = [
      { path: "/tmp/a", openedAt: 1 },
      { path: "/tmp/b", openedAt: 2 },
      { path: "/tmp/c", openedAt: 3 },
      { path: "/tmp/d", openedAt: 4 },
    ];
    const { pinned, projects } = projectRailSections(
      recents,
      "/tmp/a",
      ["/tmp/a", "/tmp/b", "/tmp/c", "/tmp/d"],
      ["/tmp/d", "/tmp/b"],
    );
    expect(pinned.map((item) => item.path)).toEqual(["/tmp/b", "/tmp/d"]);
    expect(projects.map((item) => item.path)).toEqual(["/tmp/c", "/tmp/a"]);
  });

  it("orders by last use even after switching updates openedAt", () => {
    const order = ["/tmp/a", "/tmp/b", "/tmp/c"];
    const use = { "/tmp/a": 1, "/tmp/b": 4 };
    const recents = [
      { path: "/tmp/a", openedAt: 1 },
      { path: "/tmp/b", openedAt: 2 },
      { path: "/tmp/c", openedAt: 3 },
    ];
    const paths = (cwd: string) =>
      projectRailSections(recents, cwd, order, [], use).projects.map((p) => p.path);
    expect(paths("/tmp/b")).toEqual(["/tmp/b", "/tmp/c", "/tmp/a"]);
    recents[0].openedAt = 5;
    expect(paths("/tmp/a")).toEqual(["/tmp/b", "/tmp/c", "/tmp/a"]);
  });

  it("appends new projects without reordering existing entries", () => {
    const recents = [
      { path: "/tmp/older", openedAt: 1 },
      { path: "/tmp/new", openedAt: 3 },
    ];
    const projects = new Map([
      ["/tmp/older", { path: "/tmp/older", openedAt: 1 }],
      ["/tmp/new", { path: "/tmp/new", openedAt: 3 }],
    ]);
    expect(syncProjectRailOrder(["/tmp/older"], projects)).toEqual([
      "/tmp/older",
      "/tmp/new",
    ]);
  });
});

describe("projectRailItems", () => {
  it("uses saved order for null or manual while keeping pins first", () => {
    mockLocalStorage();
    const recents = ["/a", "/b", "/c"].map((path, openedAt) => ({ path, openedAt }));
    saveProjectRailOrder(["/b", "/a", "/c"]);
    savePinnedProjects(["/c"]);
    markProjectsUsed(["/a"], 10);
    const paths = (use?: null) => projectRailItems(recents, "/a", use).map((p) => p.path);
    expect(paths(null)).toEqual(["/c", "/b", "/a"]);
    saveProjectRailSort("manual");
    expect(paths()).toEqual(["/c", "/b", "/a"]);
    saveProjectRailSort("lastUsed");
    expect(paths()).toEqual(["/c", "/a", "/b"]);
  });

  it("returns pins in saved order followed by projects in last-used order", () => {
    mockLocalStorage();
    const recents = ["/a", "/b", "/c", "/d"].map((path, openedAt) => ({ path, openedAt }));
    saveProjectRailOrder(["/c", "/a", "/b", "/d"]);
    savePinnedProjects(["/d", "/b"]);
    markProjectsUsed(["/a", "/d"], 10);
    expect(projectRailItems(recents, "/c").map((p) => p.path)).toEqual([
      "/b", "/d", "/a", "/c",
    ]);
  });

  it("retains unseen order slots but uses the visible path spelling for dragging", () => {
    mockLocalStorage();
    saveProjectRailOrder(["C:/Work/Old", "C:/Work/Here"]);
    expect(placeNewRailProjects(["c:/work/here", "C:/Work/New"])).toEqual([
      "C:/Work/Old", "c:/work/here", "C:/Work/New",
    ]);
  });

  it("ignores home as a current folder", () => {
    expect(
      projectRailItems([{ path: "/tmp/app", openedAt: 1 }], "/Users/me").map(
        (item) => item.path,
      ),
    ).toEqual(["/tmp/app"]);
  });
});

describe("pinned projects", () => {
  beforeEach(mockLocalStorage);
  afterEach(mockLocalStorage);

  it("keeps pins past twenty recents without keeping other old projects", () => {
    rememberProject("C:/Code/Pinned");
    rememberProject("/tmp/old");
    savePinnedProjects(["c:/code/pinned"]);
    saveProjectRailOrder(["C:/Code/Pinned", "/tmp/old"]);
    markProjectsUsed(["C:/Code/Pinned", "/tmp/old"], 1);
    for (let i = 0; i < 25; i++) rememberProject(`/tmp/p${i}`);

    const recents = loadRecents();
    expect(recents.map((p) => p.path)).toContain("C:/Code/Pinned");
    expect(recents).toHaveLength(21);
    expect(projectRailItems(recents, "~")[0].path).toBe("C:/Code/Pinned");
    expect(loadPinnedProjects()).toEqual(["c:/code/pinned"]);
    expect(loadProjectRailOrder()).toEqual(["C:/Code/Pinned"]);
    expect(loadProjectUse()).toEqual({ "c:/code/pinned": 1 });
  });

  it("gives a project added back after eviction a fresh place at the top", () => {
    rememberProject("/tmp/old");
    markProjectsUsed(["/tmp/old"], 1);
    for (let i = 0; i < 20; i++) rememberProject(`/tmp/p${i}`);
    markProjectsUsed(loadRecents().map((item) => item.path), 5);
    const recents = rememberProject("/tmp/old");
    seedProjectUse(recents);
    expect(projectRailItems(recents, "~")[0].path).toBe("/tmp/old");
  });

  it("shows an imported pin even when it is missing from recents", () => {
    savePinnedProjects(["/tmp/old"]);
    expect(collectRailProjects([], "~").has("/tmp/old")).toBe(true);
    expect(projectRailItems([], "~").map((p) => p.path)).toEqual(["/tmp/old"]);
    expect(projectRailSections([], "~", [], ["/tmp/other"]).pinned).toEqual([
      { path: "/tmp/other", openedAt: 0 },
    ]);
  });
});

describe("forgetProject", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("drops the recent entry, rail order slot, and pin", () => {
    rememberProject("/tmp/keep");
    rememberProject("/tmp/gone");
    saveProjectRailOrder(["/tmp/keep", "/tmp/gone"]);
    savePinnedProjects(["/tmp/gone"]);
    markProjectsUsed(["/tmp/gone"], 5);

    expect(forgetProject("/tmp/gone").map((item) => item.path)).toEqual([
      "/tmp/keep",
    ]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/keep"]);
    expect(loadProjectRailOrder()).toEqual(["/tmp/keep"]);
    expect(loadPinnedProjects()).toEqual([]);
    expect(loadProjectUse()).toEqual({});
  });

  it("treats differently-cased Windows paths as one project", () => {
    rememberProject("C:/Users/me/Code/App");
    rememberProject("c:/users/ME/code/app");
    expect(loadRecents().map((item) => item.path)).toEqual([
      "c:/users/ME/code/app",
    ]);
  });
});

describe("replaceProjectPath", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  it("keeps rail order and pin state under the renamed path", () => {
    rememberProject("/work/other");
    rememberProject("/work/monocode");
    saveProjectRailOrder(["/work/other", "/work/monocode"]);
    savePinnedProjects(["/work/monocode"]);
    markProjectsUsed(["/work/monocode"], 5);

    expect(
      replaceProjectPath("/work/monocode", "/work/monocode-personal").map(
        (item) => item.path,
      ),
    ).toEqual(["/work/monocode-personal", "/work/other"]);
    expect(loadProjectRailOrder()).toEqual([
      "/work/other",
      "/work/monocode-personal",
    ]);
    expect(loadPinnedProjects()).toEqual(["/work/monocode-personal"]);
    expect(loadProjectUse()).toEqual({ "/work/monocode-personal": 5 });
  });
});

describe("archiveProject", () => {
  beforeEach(() => {
    mockLocalStorage();
  });

  afterEach(() => {
    mockLocalStorage();
  });

  it("files the project in the archive and takes it off the rail", () => {
    rememberProject("/tmp/keep");
    rememberProject("/tmp/gone");
    savePinnedProjects(["/tmp/gone"]);

    expect(archiveProject("/tmp/gone").map((item) => item.path)).toEqual([
      "/tmp/keep",
    ]);
    expect(loadArchivedProjects().map((item) => item.path)).toEqual([
      "/tmp/gone",
    ]);
    expect(loadPinnedProjects()).toEqual([]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/keep"]);
  });

  it("opening a project again restores it from the archive", () => {
    rememberProject("/tmp/gone");
    markProjectsUsed(["/tmp/gone"], 1);
    archiveProject("/tmp/gone");
    expect(loadArchivedProjects()).toHaveLength(1);
    expect(loadProjectUse()).toEqual({});

    const restored = rememberProject("/tmp/gone");
    seedProjectUse(restored);
    expect(loadProjectUse()["/tmp/gone"]).toBe(restored[0].openedAt);
    expect(loadArchivedProjects()).toEqual([]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/gone"]);
  });

  it("an archive synced from another desktop drops the last-used stamp too", () => {
    rememberProject("/tmp/gone");
    rememberProject("/tmp/keep");
    markProjectsUsed(["/tmp/gone"], 1);
    markProjectsUsed(["/tmp/keep"], 2);
    replaceArchivedProjects([{ path: "/tmp/gone", archivedAt: 3 }]);
    expect(loadRecents().map((item) => item.path)).toEqual(["/tmp/keep"]);
    expect(loadProjectUse()).toEqual({ "/tmp/keep": 2 });

    // Restored on the other desktop: back on the rail as just added.
    const before = Date.now();
    replaceArchivedProjects([]);
    expect(loadRecents().map((item) => item.path)).toContain("/tmp/gone");
    expect(loadProjectUse()["/tmp/gone"]).toBeGreaterThanOrEqual(before);
  });

  it("a stale stamp does not survive adding the project again", () => {
    markProjectsUsed(["/tmp/back"], 1);
    const added = rememberProject("/tmp/back");
    seedProjectUse(added);
    expect(loadProjectUse()["/tmp/back"]).toBe(added[0].openedAt);
    // Opening it again is navigation: the stamp stays.
    markProjectsUsed(["/tmp/back"], 5);
    rememberProject("/tmp/back");
    expect(loadProjectUse()["/tmp/back"]).toBe(5);
  });

  it("delete drops an archived project instead of restoring it", () => {
    rememberProject("/tmp/gone");
    archiveProject("/tmp/gone");
    forgetProject("/tmp/gone");
    expect(loadArchivedProjects()).toEqual([]);
    expect(loadRecents()).toEqual([]);
  });
});

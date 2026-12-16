import { describe, expect, it } from "vitest";
import {
  mapLocalStorage,
  parkedSummary,
  PARKED_FEATURES,
} from "./mapLocalStorage";

describe("mapLocalStorage", () => {
  it("skips credential-looking keys", () => {
    const result = mapLocalStorage(
      { "monocode.apiKey": "x", "monocode.uiScale": "1" },
      {},
    );
    expect(result.skipped).toEqual([
      { item: "monocode.apiKey", reason: "may hold a credential" },
    ]);
    expect(result.writes).toEqual({ "monocode.uiScale": "1" });
    expect(result.parked).toEqual({});
    expect("monocode.apiKey" in result.parked).toBe(false);
  });

  it("skips usage cache, runtime state, smoke, and move-in keys", () => {
    const old = {
      "monocode.usageSnapshot.v1:claude%3Adefault": "{}",
      "monocode.usageEpoch.v1:foo": "1",
      "monocode.remote-tabs.v2": "[]",
      "monocode.remote-pending-worktrees.v1": "[]",
      "monocode.smoke.seeded": "1",
      "monocode.moveIn.v1": "{}",
    };
    const result = mapLocalStorage(old, {});
    expect(result.skipped.map((s) => s.item).sort()).toEqual(
      Object.keys(old).sort(),
    );
    expect(result.writes).toEqual({});
    expect(result.counts.skipped).toBe(6);
  });

  it("merges project rail arrays with old order first", () => {
    const old = {
      "monocode.projectRailOrder": JSON.stringify([
        "/a",
        "/b",
        "/c",
      ]),
    };
    const current = {
      "monocode.projectRailOrder": JSON.stringify(["/b", "/d"]),
    };
    const result = mapLocalStorage(old, current);
    expect(result.writes["monocode.projectRailOrder"]).toBe(
      JSON.stringify(["/a", "/b", "/c", "/d"]),
    );
    expect(result.counts.railOrder).toBe(3);
  });

  it("merges recentProjects by path with newest openedAt", () => {
    const old = {
      "monocode.recentProjects": JSON.stringify([
        { path: "/alpha", openedAt: 100 },
        { path: "/beta", openedAt: 50 },
      ]),
    };
    const current = {
      "monocode.recentProjects": JSON.stringify([
        { path: "/beta", openedAt: 200 },
        { path: "/gamma", openedAt: 10 },
      ]),
    };
    const result = mapLocalStorage(old, current);
    expect(JSON.parse(result.writes["monocode.recentProjects"])).toEqual([
      { path: "/beta", openedAt: 200 },
      { path: "/alpha", openedAt: 100 },
      { path: "/gamma", openedAt: 10 },
    ]);
    expect(result.counts.projects).toBe(2);
  });

  it("merges sessionFolders with current winning per project key", () => {
    const old = {
      "monocode.sessionFolders": JSON.stringify({
        "/shared": [{ id: "1", name: "Old", sessionIds: [], collapsed: false }],
        "/old-only": [],
      }),
    };
    const current = {
      "monocode.sessionFolders": JSON.stringify({
        "/shared": [{ id: "2", name: "New", sessionIds: [], collapsed: true }],
      }),
    };
    const result = mapLocalStorage(old, current);
    const merged = JSON.parse(result.writes["monocode.sessionFolders"]);
    expect(merged["/shared"][0].name).toBe("New");
    expect(merged["/old-only"]).toEqual([]);
    expect(result.counts.sessionFolders).toBe(2);
  });

  it("copies known rebuild keys when missing from current", () => {
    const result = mapLocalStorage(
      { "monocode.uiScale": "1.25", "monocode.lastModel": '{"harness":"claude"}' },
      {},
    );
    expect(result.writes).toEqual({
      "monocode.uiScale": "1.25",
      "monocode.lastModel": '{"harness":"claude"}',
    });
    expect(result.counts.settings).toBe(2);
  });

  it("counts existing known keys without writing", () => {
    const result = mapLocalStorage(
      { "monocode.uiScale": "1.25" },
      { "monocode.uiScale": "1.25" },
    );
    expect(result.writes).toEqual({});
    expect(result.counts.existing).toBe(1);
    expect(result.counts.settings).toBe(1);
  });

  it("parks unknown monocode keys and summarizes by feature", () => {
    const old = {
      "monocode.fork.games.best": "{}",
      "monocode.fork.games.other": "1",
      "monocode:unknown-future": "x",
    };
    const result = mapLocalStorage(old, {});
    expect(result.parked).toEqual(old);
    expect(result.counts.parked).toBe(3);
    const summary = parkedSummary(result.parked);
    expect(summary).toContainEqual({
      feature: "Games",
      keys: ["monocode.fork.games.best", "monocode.fork.games.other"],
    });
    expect(summary).toContainEqual({
      feature: "Other old settings",
      keys: ["monocode:unknown-future"],
    });
    expect(PARKED_FEATURES["monocode.fork.games."]).toBe("Games");
  });

  it("skips non-monocode keys", () => {
    const result = mapLocalStorage({ "other.app": "1" }, {});
    expect(result.skipped).toEqual([
      { item: "other.app", reason: "not MonoCode's" },
    ]);
  });

  it("is idempotent after applying writes to current", () => {
    const old = {
      "monocode.recentProjects": JSON.stringify([
        { path: "/a", openedAt: 1 },
      ]),
      "monocode.uiScale": "1.1",
      "monocode.fork.games.score": "9",
    };
    const current = { "monocode.uiScale": "1.0" };
    const first = mapLocalStorage(old, current);
    const mergedCurrent = { ...current, ...first.writes };
    const second = mapLocalStorage(old, mergedCurrent);
    expect(second.writes).toEqual({});
  });
});
describe("archived projects", () => {
  it("merges {path, archivedAt} entries by path", () => {
    const result = mapLocalStorage(
      { "monocode.archivedProjects": JSON.stringify([{ path: "/a", archivedAt: 1 }]) },
      { "monocode.archivedProjects": JSON.stringify([{ path: "/b", archivedAt: 2 }, { path: "/a", archivedAt: 3 }]) },
    );
    const merged = JSON.parse(result.writes["monocode.archivedProjects"]);
    expect(merged.map((item: { path: string }) => item.path).sort()).toEqual(["/a", "/b"]);
  });
});

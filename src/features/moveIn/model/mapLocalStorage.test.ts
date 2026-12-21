import { describe, expect, it } from "vitest";
import {
  mapLocalStorage,
  parkedSummary,
  PARKED_FEATURES,
} from "./mapLocalStorage";

describe("mapLocalStorage", () => {
  it("converts legacy project Monos into a repeatable roster alongside current Monos", () => {
    const key = "monocode:mono-roster";
    const old = {
      "monocode:monos": JSON.stringify({ "/app": "chat-1", "/here": "chat-2" }),
      "monocode:mono-profiles": JSON.stringify({
        "/app": { name: "Skull", instructions: "Review changes" },
        "/site": { claim: "claimed", name: "Site" },
        "/off": { claim: "declined" },
      }),
      "monocode:tab-group:mascots": JSON.stringify({ "/app": "skull" }),
      "monocode:tab-group:custom-colors": JSON.stringify({ "/app": "#123456" }),
    };
    const here = {
      id: "mine",
      name: "Keep",
      sessionId: "chat-2",
      projects: ["/here"],
    };
    const current = { [key]: JSON.stringify([here]) };
    const { writes, counts, parked } = mapLocalStorage(old, current);
    expect(writes).not.toHaveProperty("monocode:monos");
    expect(writes).not.toHaveProperty("monocode:mono-profiles");
    expect(parked).toEqual({});
    expect(counts).toMatchObject({ monos: 3, monosNew: 2 });
    const roster = JSON.parse(writes[key]);
    expect(roster).toHaveLength(3);
    expect(roster).toContainEqual(here);
    expect(roster).toContainEqual(
      expect.objectContaining({
        id: expect.stringMatching(/^[A-Za-z0-9-]+$/),
        sessionId: "chat-1",
        name: "Skull",
        instructions: "Review changes",
        projects: ["/app"],
        legacyProject: "/app",
        mascot: "skull",
        color: "#123456",
      }),
    );
    expect(roster).toContainEqual(
      expect.objectContaining({
        name: "Site",
        projects: ["/site"],
        legacyProject: "/site",
      }),
    );
    expect(mapLocalStorage(old, current).writes).toEqual(writes);
    const again = mapLocalStorage(old, { ...current, ...writes });
    expect(again.counts.monosNew).toBe(0);
    expect(again.writes).toEqual({});
  });

  it("imports pre-Mono project agents and profiles into an existing roster", () => {
    const key = "monocode:mono-roster";
    const old = {
      "monocode:project-agents": JSON.stringify({ "/early": "chat", "/mixed": "older" }),
      "monocode:project-agent-profiles": JSON.stringify({
        "/early": { name: "Early", instructions: "Check builds" },
        "/claimed": { claim: "claimed", name: "Claimed" },
      }),
      "monocode:monos": JSON.stringify({ "/mixed": "newer" }),
    };
    const here = { id: "here", projects: ["/here"] };
    const { writes, parked, counts } = mapLocalStorage(old, { [key]: JSON.stringify([here]) });
    expect(parked).toEqual({});
    expect(counts.monosNew).toBe(3);
    expect(Object.keys(writes)).toEqual([key]);
    expect(JSON.parse(writes[key])).toEqual(expect.arrayContaining([
      here,
      expect.objectContaining({ sessionId: "chat", name: "Early", instructions: "Check builds" }),
      expect.objectContaining({ sessionId: "newer", legacyProject: "/mixed" }),
      expect.objectContaining({ name: "Claimed", legacyProject: "/claimed" }),
    ]));
    expect(mapLocalStorage(old, writes).writes).toEqual({});
  });

  it("keeps a newer source roster entry and parks an unrecognized legacy Mono format", () => {
    const key = "monocode:mono-roster";
    const newer = { id: "newer", legacyProject: "/p", projects: ["/p"] };
    const mapped = mapLocalStorage(
      {
        [key]: JSON.stringify([newer]),
        "monocode:monos": JSON.stringify({
          "/p": "old-chat",
          "/extra": "other-chat",
        }),
      },
      {},
    );
    const roster = JSON.parse(mapped.writes[key]);
    expect(roster).toHaveLength(2);
    expect(roster).toContainEqual(newer);
    const malformed = { "monocode:monos": "[1,2]" };
    expect(mapLocalStorage(malformed, {})).toMatchObject({
      writes: {},
      parked: malformed,
      counts: { parked: 1, monosNew: 0 },
    });
  });

  it("parks unrecognized project records without dropping valid legacy Monos", () => {
    const old = {
      "monocode:monos": JSON.stringify({
        "/app": "s1",
        "/unknown": { chat: "s2" },
      }),
    };
    const { writes, parked, counts } = mapLocalStorage(old, {});
    expect(parked).toEqual(old);
    expect(counts).toMatchObject({ monosNew: 1, parked: 1 });
    expect(JSON.parse(writes["monocode:mono-roster"])).toMatchObject([
      { projects: ["/app"], sessionId: "s1" },
    ]);
  });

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

  it("keeps current account choices per provider within a project", () => {
    const key = "monocode.providerAccountSelections.v1";
    const old = { [key]: JSON.stringify({ "/p": { claude: "old", codex: "work" } }) };
    const current = { [key]: JSON.stringify({ "/p": { claude: "new" } }) };
    const { writes } = mapLocalStorage(old, current);
    expect(JSON.parse(writes[key])).toEqual({ "/p": { claude: "new", codex: "work" } });
    expect(mapLocalStorage(old, writes).writes).toEqual({});
  });

  it("adds remote machine details by remote path without replacing current links", () => {
    const key = "monocode.remote-projects.v2";
    const a = { key: "remote://one/a", environmentId: "one", projectId: "a", cwd: "/a" };
    const b = { key: "remote://two/b", environmentId: "two", projectId: "b", cwd: "/b" };
    const old = { [key]: JSON.stringify({ [a.key]: { ...a, projectId: "old" }, [b.key]: b }) };
    const current = { [key]: JSON.stringify({ [a.key]: a }) };
    const { writes } = mapLocalStorage(old, current);
    expect(JSON.parse(writes[key])).toEqual({ [a.key]: a, [b.key]: b });
    expect(mapLocalStorage(old, writes).writes).toEqual({});
  });

  it("merges and counts individual session folders by project and id", () => {
    const key = "monocode.sessionFolders";
    const folder = (id: string) => ({ id, name: id, sessionIds: [id], collapsed: false });
    const here = { ...folder("1"), name: "Renamed", collapsed: true };
    const old = { [key]: JSON.stringify({
      "/shared": [folder("1"), folder("2"), folder("3")],
      "/other": [folder("1")],
      "/empty": [],
    }) };
    const current = { [key]: JSON.stringify({ "/shared": [here] }) };
    const { writes, counts } = mapLocalStorage(old, current);
    expect(counts).toMatchObject({ sessionFolders: 4, sessionFoldersNew: 3 });
    expect(JSON.parse(writes[key])).toEqual({
      "/shared": [here, folder("2"), folder("3")],
      "/other": [folder("1")],
      "/empty": [],
    });
    const repeat = mapLocalStorage(old, writes);
    expect(repeat.counts.sessionFoldersNew).toBe(0);
    expect(repeat.writes).toEqual({});
  });

  it("keeps a moved session only in its current folder on reimport", () => {
    const key = "monocode.sessionFolders";
    const folder = (id: string, ...sessionIds: string[]) => ({ id, name: id, sessionIds });
    const old = { [key]: JSON.stringify({
      "/p": [folder("former", "moved"), folder("mixed", "moved", "other", "other")],
    }) };
    const current = { [key]: JSON.stringify({ "/p": [folder("now", "moved")] }) };
    expect(JSON.parse(mapLocalStorage(old, {}).writes[key])).toEqual({
      "/p": [folder("former", "moved"), folder("mixed", "other")],
    });
    const { writes, counts } = mapLocalStorage(old, current);
    expect(JSON.parse(writes[key])).toEqual({
      "/p": [folder("now", "moved"), folder("mixed", "other")],
    });
    expect(counts.sessionFoldersNew).toBe(1);
    expect(mapLocalStorage(old, writes).writes).toEqual({});
    expect(mapLocalStorage(old, writes).counts.sessionFoldersNew).toBe(0);
  });

  it("adds provider settings for missing projects and keeps existing overrides", () => {
    const key = "monocode.projectProviderSettings.v1";
    const imported = { defaultModel: "work", hidden: ["claude"] };
    const local = { defaultModel: "local" };
    const old = { [key]: JSON.stringify({ "/a": imported, "/b": imported }) };
    const current = { [key]: JSON.stringify({ "/a": local }) };
    const { writes } = mapLocalStorage(old, current);
    expect(JSON.parse(writes[key])).toEqual({ "/a": local, "/b": imported });
    expect(mapLocalStorage(old, writes).writes).toEqual({});
  });

  it("moves legacy task picks into the current store without losing newer choices", () => {
    const key = "monocode.taskPicks";
    const old = {
      "monocode.fork.taskPicks": JSON.stringify({
        answer: { "0.0 Start": "ticked", "0.1 Finish": "off", "0.2 Review": "off" },
      }),
    };
    const current = { [key]: JSON.stringify({ answer: { "0.2 Review": "ticked" } }) };
    const { writes, parked } = mapLocalStorage(old, current);
    expect(parked).toEqual({});
    expect(JSON.parse(writes[key])).toEqual({
      answer: { "0.0 Start": "ticked", "0.1 Finish": "off", "0.2 Review": "ticked" },
    });
    expect(mapLocalStorage(old, writes).writes).toEqual({});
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

  it("joins a Mono's local and imported chats and workers instead of keeping only one side", () => {
    const old = {
      "monocode:mono-past-chats": JSON.stringify({ m: [{ id: "A", title: "a", at: 1 }, { id: "B", title: "b", at: 2 }] }),
      "monocode:mono-worker-ids": JSON.stringify({ m: ["w1", "w2"] }),
    };
    const current = {
      "monocode:mono-past-chats": JSON.stringify({ m: [{ id: "A", title: "a here", at: 3 }] }),
      "monocode:mono-worker-ids": JSON.stringify({ m: ["w1"] }),
    };
    const { writes } = mapLocalStorage(old, current);
    const chats = JSON.parse(writes["monocode:mono-past-chats"]).m;
    expect(chats.map((chat: { id: string; title: string }) => `${chat.id}:${chat.title}`))
      .toEqual(["A:a here", "B:b"]);
    expect(JSON.parse(writes["monocode:mono-worker-ids"]).m).toEqual(["w1", "w2"]);
  });
});

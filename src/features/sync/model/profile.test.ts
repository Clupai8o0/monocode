// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { isClientPath, projectKey, projectIndex } from "./projectKeys";
import { mergeSections, checkpoint, type Sections } from "./profile";
import { readSettings, applySettings, settingKeys, validSettings } from "./settings";

afterEach(() => localStorage.clear());

describe("portable project keys", () => {
  it("matches SSH and HTTPS without sending usernames, credentials, queries or fragments", () => {
    for (const origin of [
      "https://me:secret@GitHub.COM/Org/Repo.git?token=secret#ref",
      "git@GitHub.COM:Org/Repo.git", "ssh://git@GITHUB.com/Org/Repo.git/",
      "git://github.com/Org/Repo",
    ]) {
      expect(projectKey("/work/a", origin)).toBe("github.com/Org/Repo");
    }
    expect(projectKey("/work/app/", null)).toBe("name:app");
    expect(projectKey("C:\\work\\app", "file:///tmp/private")).toBe("name:app");
    expect(projectKey("/work/app", "/Users/me/private.git")).toBe("name:app");
    expect(projectKey("/work/app", "file:/Users/me/private.git")).toBe("name:app");
  });

  it("filters clients before resolving origins, including Windows paths and dot segments", () => {
    for (const path of [
      "~/Documents/projects/upwork/private", "/Users/a/Documents/Projects/Upwork",
      "C:\\Users\\a\\Documents\\projects\\upwork\\repo", "/home/a/Documents/projects/x/../upwork/p",
    ]) {
      expect(isClientPath(path)).toBe(true);
    }
    expect(isClientPath("/Users/a/Documents/projects/upworker")).toBe(false);
    const index = projectIndex({
      "/a": "git@Host:o/r", "/b": "https://host/o/r.git",
      "~/Documents/projects/upwork/Private": "git@Host:o/r",
      "remote://machine/repo": null,
    });
    expect(index.paths.get("host/o/r")).toEqual(["/a", "/b"]);
    expect(index.keys.size).toBe(2);
  });
});

it("reads and writes only allowlisted preferences, including known feature booleans", () => {
  const excluded = [
    "providerAccounts", "providerAccounts.foo", "meterAccounts", "binaryPath", "claudePath",
    "remoteMachines", "projectLocations", "jira", "linear", "token", "apiKey",
    "habits", "chatBackgroundPath", "sync", "features.launch", "futureSecret",
  ].map((name) => "monocode." + name);
  for (const key of excluded) localStorage.setItem(key, "secret");
  localStorage.setItem("monocode.sounds", "0");
  localStorage.setItem("monocode.features", '{"notes":true,"token":"secret","futureSecret":true}');
  const settings = readSettings();
  expect(settingKeys.filter(key => /token|secret|account|path|machine/i.test(key))).toEqual([]);
  expect(settings).toEqual({ "monocode.sounds": false, "monocode.features": { notes: true } });
  applySettings({ ...settings, "monocode.providerAccounts": "changed", "monocode.maskEmails": true });
  expect(localStorage.getItem("monocode.maskEmails")).toBe("1");
  for (const key of excluded) expect(localStorage.getItem(key)).toBe("secret");
});

it("round-trips only supported sidebar densities", () => {
  for (const density of ["comfortable", "compact"]) {
    const settings = { "monocode.sidebarDensity": density };
    expect(validSettings(settings)).toBe(true);
    applySettings(settings);
    expect(readSettings()).toEqual(settings);
  }
  expect(validSettings({ "monocode.sidebarDensity": "hidden" })).toBe(false);
});

it("round-trips only supported project orders", () => {
  for (const sort of ["manual", "lastUsed"]) {
    const settings = { "monocode.projectRailSort": sort };
    expect(validSettings(settings)).toBe(true);
    applySettings(settings);
    expect(readSettings()).toEqual(settings);
  }
  for (const sort of ["lastused", "compact", null, true, 1]) {
    expect(validSettings({ "monocode.projectRailSort": sort })).toBe(false);
  }
});

const mono = { name: "A", color: "red", mascot: "ghost", projects: ["name:repo"] };
const original: Sections = {
  monos: { a: mono }, souls: { a: "old" },
  projects: { "name:repo": { pinned: true } },
  settings: { "monocode.sounds": true },
};

describe("section sync", () => {
  it("takes the changed side per section and propagates deletions", async () => {
    const base = await checkpoint(original, original);
    const local = { ...original, monos: {}, settings: {} };
    const hub = { ...original, souls: { a: "updated" }, projects: {} };
    expect(await mergeSections(local, hub, base)).toEqual({
      monos: {}, souls: {}, projects: {}, settings: {},
    });
  });

  it("only fills automatic order slots on first sync or a newly matched key", async () => {
    const empty = { ...original, projects: {} };
    const matches = new Set(["name:repo"]);
    for (const base of [undefined, await checkpoint(empty, empty)]) {
      const hub = { ...original, projects: { "name:repo": { archivedAt: 123 } } };
      for (const entry of [{ pinned: true, order: 1 }, { groupId: "mine" }]) {
        const local = { ...original, projects: { "name:repo": entry } };
        expect((await mergeSections(local, hub, base, matches)).projects).toEqual(local.projects);
      }
      const slot = { ...original, projects: { "name:repo": { order: 1 } } };
      expect((await mergeSections(slot, hub, base, matches)).projects).toEqual(hub.projects);
      expect((await mergeSections(slot, original, base, matches)).projects)
        .toEqual({ "name:repo": { order: 1, pinned: true } });
    }
  });

  it("retains independent edits and prefers local changes on the same id or key", async () => {
    const base = await checkpoint(original, original);
    const local = {
      monos: { a: { ...mono, name: "Local" } }, souls: { a: "local" },
      projects: { "name:repo": { order: 0 } }, settings: { "monocode.sounds": false },
    };
    const hub = {
      monos: { a: { ...mono, name: "Hub" }, b: mono }, souls: { a: "hub", b: "other" },
      projects: { "name:repo": { order: 1 }, "name:other": { order: 2 } },
      settings: { "monocode.uiScale": 1.2 },
    };
    expect(await mergeSections(local, hub, base)).toEqual({
      monos: { ...local.monos, b: mono }, souls: { a: "local", b: "other" },
      projects: { ...local.projects, "name:other": { order: 2 } },
      settings: { ...local.settings, "monocode.uiScale": 1.2 },
    });
  });

  it("does not re-upload an omitted SOUL when a different file changes", async () => {
    const here = { ...original, monos: { a: mono, b: mono }, souls: { a: "old", b: "old" } };
    const hub = { ...here, souls: { b: "old" } };
    const base = await checkpoint(here, hub);
    const local = { ...here, souls: { ...here.souls, b: "edited" } };
    expect((await mergeSections(local, hub, base)).souls).toEqual({ b: "edited" });
  });

  it("keeps unmatched hub projects and Mono links through local edits", async () => {
    const here = { ...original, projects: {}, monos: { a: { ...mono, projects: [] } } };
    const base = await checkpoint(here, original);
    const merged = await mergeSections({
      ...here, projects: { "name:new": { pinned: true } },
      monos: { a: { ...here.monos.a, name: "Edited" } },
    }, original, base, new Set(["name:new"]));
    expect(merged.projects["name:repo"]).toEqual({ pinned: true });
    expect(merged.monos.a).toEqual({ ...mono, name: "Edited" });
    const newlyMatched = await mergeSections({
      ...here, projects: { "name:new": { pinned: true } },
      monos: { a: { ...here.monos.a, name: "Edited" } },
    }, original, base, new Set(["name:new", "name:repo"]));
    expect(newlyMatched).toEqual(merged);
  });
});

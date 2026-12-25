// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listMonos, ROSTER_KEY } from "../../monos/model/mono";
import { loadPinnedProjects, loadRecents } from "../../projects/model/recents";
import { loadMaskEmails, saveMaskEmails } from "../../settings/model/displayPrefs";
import { clearFeatureSwitchTestOverride, pendingFeatureOn, subscribeFeatures } from "../../switches/model/featureSwitches";
import { syncOnce } from "./sync";
import { seedStarterMonos } from "../../monos/starters/starterMono";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../platform/tauri/platform", async importOriginal => ({
  ...await importOriginal<typeof import("../../../platform/tauri/platform")>(), IS_MAC: true,
}));
const client = "/Users/me/Documents/projects/upwork/Private";
const alias = "/Users/me/Shortcut";
const repo = "/Users/me/one";
const other = "/Users/me/two";
const mono = { id: "abc", name: "Scout", mascot: "ghost", color: "blue" };
const data = (key: string, value: unknown) => localStorage.setItem(key, JSON.stringify(value));
let doc: { rev: number; body: string | null };
let files: Record<string, string>;
let conflict: boolean;

beforeEach(() => {
  doc = { rev: 0, body: null };
  files = {};
  conflict = false;
  vi.mocked(invoke).mockImplementation(async (cmd, input: any) => {
    if (cmd === "sync_project_origins") {
      expect(input.paths).not.toContain(client);
      const publicPaths = input.paths.filter((path: string) => path !== alias);
      return ["Desktop", Object.fromEntries(publicPaths.map((path: string) => [path, "git@Host:o/r.git"])),
        input.paths.includes(alias) ? { [alias]: client } : {}];
    }
    if (cmd === "autosave_set_enabled") return;
    if (cmd === "mono_read" || cmd === "mono_save") {
      expect(input.path).toBe("SOUL.md");
      const hash = files[input.mono] ?? "missing";
      if (cmd === "mono_read") return { text: files[input.mono] ?? null, hash };
      expect(input.expectedHash).toBe(hash);
      return files[input.mono] = input.text;
    }
    if (cmd === "remote_request") {
      expect(input.machineId).toBe("hub");
      expect(input.params.name).toBe("profile");
      if (input.method === "sync.get") return doc;
      expect(input.method).toBe("sync.put");
      expect(input.params.baseRev).toBe(doc.rev);
      if (conflict) {
        conflict = false;
        const profile = JSON.parse(doc.body!);
        profile.sections.settings["monocode.uiScale"] = 1.2;
        doc = { rev: doc.rev + 1, body: JSON.stringify(profile) };
        return { ok: false, conflict: true, ...doc };
      }
      doc = { body: input.params.body, rev: doc.rev + 1 };
      return { ok: true, rev: doc.rev };
    }
    throw new Error("Unexpected command " + cmd);
  });
});
afterEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

it("round trips a profile between two desktops without forwarding private data or erasing local links", async () => {
  data(ROSTER_KEY, [
    { ...mono, projects: [repo, client], sessionId: "old-chat", legacyProject: repo },
    { ...mono, id: "private", projects: [client], name: "Private" },
  ]);
  files = { abc: "Be brief", private: "confidential" };
  data("monocode.projectRailOrder", [client, repo]);
  data("monocode.projectRailPinned", [repo, client]);
  data("monocode.projectGroups", [
    { id: "one", name: "Apps" }, { id: "two", name: "Private" },
  ]);
  data("monocode.projectGroupAssignments", { [repo]: "one", [client]: "two" });
  await syncOnce("hub");
  expect(doc.body).not.toMatch(/Private|private|old-chat|sessionId|Users|confidential/);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects).toEqual(["host/o/r"]);

  localStorage.clear();
  files = {};
  data("monocode.recentProjects", [{ path: other }, { path: repo }, { path: client }]);
  // The rail auto-creates an order slot as soon as a checkout is opened.
  data("monocode.projectRailOrder", [other, repo]);
  data("monocode.projectRailPinned", [client]);
  let base = await syncOnce("hub");
  data(ROSTER_KEY, [{ ...listMonos()[0], sessionId: "this-chat", job: "Finds things", asks: ["Look around"] }]);
  const renamed = JSON.parse(doc.body!);
  renamed.sections.monos.abc.name = "New";
  doc = { rev: doc.rev + 1, body: JSON.stringify(renamed) };
  base = await syncOnce("hub", base);
  expect(listMonos()[0]).toMatchObject({
    name: "New", sessionId: "this-chat", job: "Finds things", asks: ["Look around"], projects: [other, repo],
  });
  expect(files.abc).toBe("Be brief");
  expect(loadPinnedProjects().sort()).toEqual([other, repo, client].sort());
  expect(JSON.parse(localStorage.getItem("monocode.projectGroupAssignments")!))
    .toEqual({ [other]: "one", [repo]: "one" });
  const rev = doc.rev;
  await syncOnce("hub", base);
  expect(doc.rev).toBe(rev);
});

it("retries a stale write without dropping the other device's new setting", async () => {
  const base = await syncOnce("hub");
  conflict = true;
  localStorage.setItem("monocode.maskEmails", "1");
  await syncOnce("hub", base);
  expect(doc.rev).toBe(3);
  expect(JSON.parse(doc.body!).sections.settings)
    .toEqual({ "monocode.maskEmails": true, "monocode.uiScale": 1.2 });
});

it("applies other preferences and removes retired Crayon settings from the hub", async () => {
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.settings = {
    "monocode.crayonTheme": true,
    "monocode.crayonPalette": JSON.stringify({ pane: "#123456" }),
    "monocode.tabAnimationsEnabled": false,
  };
  doc = { rev: 2, body: JSON.stringify(next) };

  const saved = await syncOnce("hub", base);
  expect(localStorage.getItem("monocode.tabAnimationsEnabled")).toBe("0");
  expect(doc.rev).toBe(3);
  expect(JSON.parse(doc.body!).sections.settings).toEqual({ "monocode.tabAnimationsEnabled": false });
  await syncOnce("hub", saved);
  expect(doc.rev).toBe(3);
});

it("drops the retired Working card setting an older build still syncs", async () => {
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.settings = {
    "monocode.liveAgentsEnabled": false,
    "monocode.tabAnimationsEnabled": false,
  };
  doc = { rev: 2, body: JSON.stringify(next) };

  await syncOnce("hub", base);
  expect(localStorage.getItem("monocode.tabAnimationsEnabled")).toBe("0");
  expect(localStorage.getItem("monocode.liveAgentsEnabled")).toBeNull();
  expect(JSON.parse(doc.body!).sections.settings).toEqual({ "monocode.tabAnimationsEnabled": false });
});

it("rejects unknown settings even alongside a retired Crayon key", async () => {
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.settings = { "monocode.crayonTheme": true, "monocode.someOtherKey": true };
  doc = { rev: 2, body: JSON.stringify(next) };
  await expect(syncOnce("hub", base)).rejects.toThrow("Invalid sync profile");
});

it("applies archives and restores the matching project on unarchive", async () => {
  data("monocode.archivedProjects", [{ path: repo, archivedAt: 1234 }]);
  await syncOnce("hub");
  localStorage.clear();
  data("monocode.recentProjects", [{ path: other }]);
  const base = await syncOnce("hub");
  expect(loadRecents()).toEqual([]);
  const next = JSON.parse(doc.body!);
  next.sections.projects = {};
  doc = { rev: 2, body: JSON.stringify(next) };
  await syncOnce("hub", base);
  expect(loadRecents()[0].path).toBe(other);
});

it("matches built-in Monos across installations without moving their local identities", async () => {
  await seedStarterMonos();
  const [first] = listMonos();
  data(ROSTER_KEY, [{ ...first, name: "Custom helper", projects: [repo] }, ...listMonos().slice(1)]);
  files[first.id] = "edited soul";
  await syncOnce("hub");
  localStorage.clear();
  await seedStarterMonos();
  data("monocode.recentProjects", [{ path: other }]);
  const ids = listMonos().map(m => m.id);
  expect(ids[0]).not.toBe(first.id);
  await syncOnce("hub");
  expect(listMonos().map(m => m.id)).toEqual(ids);
  expect(listMonos()[0]).toMatchObject({ name: "Custom helper", projects: [other] });
  expect(files[ids[0]]).toBe("edited soul");
});

it("does not upload client folder names from mixed groups or Mono instructions", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [client, repo] }]);
  files.abc = "Help with Private";
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  files.abc = "Be brief";
  data("monocode.projectGroups", [{ id: "group", name: "Private" }]);
  data("monocode.projectGroupAssignments", { [repo]: "group", [client]: "group" });
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  expect(doc.body).toBeNull();
});

it("protects the alias and resolved client name in mixed Monos, souls and groups", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [alias, repo], name: "Private helper" }]);
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  data(ROSTER_KEY, [{ ...mono, projects: [alias, repo] }]);
  files.abc = "Help with Shortcut";
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  files.abc = "Help with Private";
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  files.abc = "Shortcut_notes for Private_work";
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  files.abc = "Be clear";
  data("monocode.projectGroups", [{ id: "mixed", name: "Private" }]);
  data("monocode.projectGroupAssignments", { [repo]: "mixed", [alias]: "mixed" });
  await expect(syncOnce("hub")).rejects.toThrow("Unsafe sync");
  expect(doc.body).toBeNull();
  data("monocode.projectGroups", [{ id: "mixed", name: "Public" }]);
  data(ROSTER_KEY, [
    { ...mono, projects: [alias, repo] },
    { ...mono, id: "legacy", legacyProject: alias, projects: [repo] },
  ]);
  await syncOnce("hub");
  expect(doc.body).not.toMatch(/Private|Shortcut|legacy|Users/);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects).toEqual(["host/o/r"]);
});

it.each([client, alias])("syncs the last unlink while keeping %s local", async path => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo, path] }]);
  files.abc = "Be brief";
  const base = await syncOnce("hub");
  data(ROSTER_KEY, [{ ...mono, projects: [path] }]);
  const saved = await syncOnce("hub", base);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects).toEqual([]);
  expect(doc.body).not.toMatch(/Private|Shortcut|Users/);
  expect(listMonos()[0].projects).toEqual([path]);
  data(ROSTER_KEY, [{ ...mono, name: "Client draft", projects: [path] }]);
  files.abc = "Confidential edits";
  await syncOnce("hub", saved);
  expect(doc.rev).toBe(2);
  expect(files.abc).toBe("Confidential edits");
  expect(JSON.parse(doc.body!).sections.souls.abc).toBe("Be brief");
});

it("restores a missing local SOUL from the hub while its Mono exists", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [] }]);
  files.abc = "Keep me";
  const base = await syncOnce("hub");
  delete files.abc;
  await syncOnce("hub", base);
  expect(files.abc).toBe("Keep me");
  expect(doc.rev).toBe(1);
});

it("checkpoints the actual SOUL until the Mono is removed", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [] }]);
  files.abc = "Keep me";
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.souls = {};
  doc = { rev: 2, body: JSON.stringify(next) };
  const saved = await syncOnce("hub", base);
  expect(files.abc).toBe("Keep me");
  expect(saved.souls.entries).toEqual(base.souls.entries);
  await syncOnce("hub", saved);
  expect(doc.rev).toBe(2);
  next.sections.monos = {};
  doc = { rev: 3, body: JSON.stringify(next) };
  expect((await syncOnce("hub", saved)).souls.entries).toEqual({});
});

it("keeps hub keys, pins, Mono and soul when origin lookup fails", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo] }]);
  data("monocode.projectRailPinned", [repo]);
  files.abc = "Be clear";
  const base = await syncOnce("hub");
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input) =>
    cmd === "sync_project_origins" ? ["Desktop", {}, {}] : request(cmd, input));
  await syncOnce("hub", base);
  expect(doc.rev).toBe(1);
  expect(JSON.parse(doc.body!).sections.projects).toEqual({ "host/o/r": { pinned: true } });
  expect(loadPinnedProjects()).toEqual([repo]);
  expect(listMonos()[0].projects).toEqual([repo]);
});

it("unlinks only the previously shared key after a temporary lookup failure", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo, client] }]);
  const base = await syncOnce("hub");
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input) =>
    cmd === "sync_project_origins" ? ["Desktop", {}, {}] : request(cmd, input));
  const offline = await syncOnce("hub", base);
  expect(doc.rev).toBe(1);
  const next = JSON.parse(doc.body!);
  next.sections.monos.abc.projects.push("host/o/elsewhere");
  doc = { rev: 2, body: JSON.stringify(next) };
  data(ROSTER_KEY, [{ ...mono, projects: [client] }]);
  await syncOnce("hub", offline);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects).toEqual(["host/o/elsewhere"]);
});

it("unlinks both shared projects after only one origin lookup fails", async () => {
  const origins: Record<string, string> = { [repo]: "git@Host:o/a.git", [other]: "git@Host:o/b.git" };
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input) =>
    cmd === "sync_project_origins" ? ["Desktop", origins, {}] : request(cmd, input));
  data(ROSTER_KEY, [{ ...mono, projects: [repo, other, client] }]);
  const base = await syncOnce("hub");
  delete origins[repo];
  const partial = await syncOnce("hub", base);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects.sort()).toEqual(["host/o/a", "host/o/b"]);

  data(ROSTER_KEY, [{ ...mono, projects: [client] }]);
  await syncOnce("hub", partial);
  expect(JSON.parse(doc.body!).sections.monos.abc.projects).toEqual([]);
});

it("rejects a failed display preference write even when the getter can cache it", async () => {
  saveMaskEmails(false);
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.settings["monocode.maskEmails"] = true;
  doc = { rev: 2, body: JSON.stringify(next) };
  const set = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key !== "monocode.maskEmails") set(key, value);
  });
  try {
    await expect(syncOnce("hub", base)).rejects.toThrow("Could not save");
    expect(localStorage.getItem("monocode.maskEmails")).toBe("0");
    expect(loadMaskEmails()).toBe(false);
  } finally {
    write.mockRestore();
    saveMaskEmails(false);
  }
});

it("never applies incoming preferences or switches before the roster saves", async () => {
  clearFeatureSwitchTestOverride();
  localStorage.setItem("monocode.bodyGlass", "0");
  document.documentElement.classList.remove("glass-body");
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.monos.abc = { mascot: "ghost", color: "blue", projects: [] };
  next.sections.settings = {
    "monocode.bodyGlass": true, "monocode.autosave": true, "monocode.uiScale": 1.3,
    "monocode.features": { notes: false },
  };
  doc = { rev: 2, body: JSON.stringify(next) };
  const observed: boolean[] = [];
  const stop = subscribeFeatures(() => observed.push(pendingFeatureOn("notes")));
  const set = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === ROSTER_KEY) throw new Error("quota");
    set(key, value);
  });
  try {
    await expect(syncOnce("hub", base)).rejects.toThrow("roster");
    expect(observed).not.toContain(false);
    expect(pendingFeatureOn("notes")).toBe(true);
    expect(document.documentElement.classList.contains("glass-body")).toBe(false);
    expect(document.documentElement.style.getPropertyValue("zoom")).not.toBe("1.3");
    expect(invoke).not.toHaveBeenCalledWith("autosave_set_enabled", { enabled: true });
    write.mockRestore();
    await syncOnce("hub", base);
    expect(pendingFeatureOn("notes")).toBe(false);
    expect(document.documentElement.classList.contains("glass-body")).toBe(true);
    expect(invoke).toHaveBeenCalledWith("autosave_set_enabled", { enabled: true });
  } finally {
    write.mockRestore();
    stop();
    clearFeatureSwitchTestOverride();
    document.documentElement.classList.remove("glass-body");
    document.documentElement.style.removeProperty("zoom");
  }
});

it("preserves pins and the roster when an incoming setting cannot be saved", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo] }]);
  data("monocode.projectRailPinned", [repo]);
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.projects = {};
  next.sections.monos = {};
  next.sections.settings = { "monocode.tabAnimationsEnabled": true };
  doc = { rev: 2, body: JSON.stringify(next) };
  const set = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === "monocode.tabAnimationsEnabled") throw new Error("storage full");
    set(key, value);
  });
  try {
    await expect(syncOnce("hub", base)).rejects.toThrow();
    expect(loadPinnedProjects()).toEqual([repo]);
    expect(listMonos()[0].id).toBe("abc");
  } finally {
    write.mockRestore();
  }
});

it("keeps last-used times when a pull that archives a project fails", async () => {
  const used = "monocode.projectLastUsed";
  data(ROSTER_KEY, [mono]);
  data("monocode.archivedProjects", [{ path: repo, archivedAt: 1234 }]);
  await syncOnce("hub");
  localStorage.clear();
  data("monocode.recentProjects", [{ path: other, openedAt: 1 }]);
  data(used, { [other]: 5 });
  const set = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === ROSTER_KEY) throw new Error("quota");
    set(key, value);
  });
  try {
    await expect(syncOnce("hub")).rejects.toThrow();
    expect(loadRecents().map(item => item.path)).toEqual([other]);
    expect(localStorage.getItem(used)).toBe(JSON.stringify({ [other]: 5 }));
  } finally {
    write.mockRestore();
  }
});

it("frees space taken by the failed pull before restoring larger old values", async () => {
  const order = "monocode.projectRailOrder";
  const pins = "monocode.projectRailPinned";
  data(order, [repo]);
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.projects = { "host/o/r": { pinned: true } };
  next.sections.monos.abc = { mascot: "ghost", color: "blue", projects: [] };
  doc = { rev: 2, body: JSON.stringify(next) };
  const set = localStorage.setItem.bind(localStorage);
  const write = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === ROSTER_KEY || (key === order && localStorage.getItem(pins))) throw new Error("quota");
    set(key, value);
  });
  try {
    await expect(syncOnce("hub", base)).rejects.toThrow("roster");
    expect(localStorage.getItem(order)).toBe(JSON.stringify([repo]));
    expect(localStorage.getItem(pins)).toBeNull();
  } finally {
    write.mockRestore();
  }
});

it("does not overwrite an edit made while a put is pending", async () => {
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input: any) => {
    if (input?.method === "sync.put") localStorage.setItem("monocode.sounds", "1");
    return request(cmd, input);
  });
  localStorage.setItem("monocode.sounds", "0");
  await expect(syncOnce("hub")).rejects.toThrow("Local settings changed");
  expect(localStorage.getItem("monocode.sounds")).toBe("1");
});

it("restores earlier soul edits if a later file has a concurrent edit", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [] }, { ...mono, id: "def", projects: [] }]);
  files = { abc: "one", def: "two" };
  const base = await syncOnce("hub");
  const next = JSON.parse(doc.body!);
  next.sections.souls = { abc: "new", def: "new" };
  doc = { rev: 2, body: JSON.stringify(next) };
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input: any) => {
    if (cmd === "mono_save" && input.mono === "def") throw "conflict";
    return request(cmd, input);
  });
  await expect(syncOnce("hub", base)).rejects.toThrow();
  expect(files).toEqual({ abc: "one", def: "two" });
});

it("leaves data alone on invalid profiles and failed puts", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo] }]);
  const base = await syncOnce("hub");
  const prev = doc;
  doc = { rev: 2, body: '{"schema":1,"sections":{}}' };
  await expect(syncOnce("hub", base)).rejects.toThrow();
  doc = prev;
  localStorage.setItem("monocode.maskEmails", "1");
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input: any) => {
    if (input?.method === "sync.put") throw new Error("offline");
    return request(cmd, input);
  });
  await expect(syncOnce("hub", base)).rejects.toThrow();
  expect(listMonos()).toEqual([{ ...mono, projects: [repo] }]);
  expect(localStorage.getItem("monocode.maskEmails")).toBe("1");
});

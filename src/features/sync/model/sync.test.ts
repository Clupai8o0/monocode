// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { listMonos, ROSTER_KEY } from "../../monos/model/mono";
import { loadPinnedProjects, loadRecents } from "../../projects/model/recents";
import { syncOnce } from "./sync";
import { seedStarterMonos } from "../../monos/starters/starterMono";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
const client = "/Users/me/Documents/projects/upwork/Private";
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
      return ["Desktop", Object.fromEntries(input.paths.map((path: string) => [path, "git@Host:o/r.git"]))];
    }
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
  data(ROSTER_KEY, [{ ...listMonos()[0], sessionId: "this-chat" }]);
  const renamed = JSON.parse(doc.body!);
  renamed.sections.monos.abc.name = "New";
  doc = { rev: doc.rev + 1, body: JSON.stringify(renamed) };
  base = await syncOnce("hub", base);
  expect(listMonos()[0]).toMatchObject({ name: "New", sessionId: "this-chat", projects: [other, repo] });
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

it("keeps the hub Mono and soul when its checkout becomes unavailable", async () => {
  data(ROSTER_KEY, [{ ...mono, projects: [repo] }]);
  files.abc = "Be clear";
  const base = await syncOnce("hub");
  const request = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (cmd, input) =>
    cmd === "sync_project_origins" ? ["Desktop", {}] : request(cmd, input));
  await syncOnce("hub", base);
  expect(doc.rev).toBe(1);
  expect(listMonos()[0].projects).toEqual([repo]);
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

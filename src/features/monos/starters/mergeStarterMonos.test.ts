// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { readCurrentStorage, runMoveIn } from "../../moveIn/model/moveIn";
import { loadSessionFolders, saveSessionFolders } from "../../sessions/model/sessionFolders";
import {
  findMono,
  listMonos,
  loadOpenMono,
  removeMono,
  ROSTER_KEY,
  saveMonoSessionId,
  saveOpenMono,
  updateMono,
} from "../model/mono";
import { rememberMonoWorkers } from "../model/monoContributions";
import { defaultSoul, MEMORY_MAX_BYTES, memoryWithinBudget } from "../model/monoFiles";
import { habitSchedule, loadHabits, newHabit, serializeHabits } from "../model/monoHabits";
import { isPastMonoChat, pastChats, rememberPastChat } from "../model/monoPastChats";
import { isStarterMono } from "./allStarterMonos";
import { AUDITOR_MONO } from "./auditorMono";
import { COACH_MONO } from "./coachMono";
import { DOJO_MONO } from "./dojoMono";
import { FIXER_MONO } from "./fixerMono";
import { GRAFT_MONO } from "./graftMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { MERGED_MONOS_KEY, mergeStarterMonos } from "./mergeStarterMonos";
import { OLD_SOUL_HASHES, soulHash } from "./oldStarterSouls";
import { applyReadableMonos } from "./readableMonos";
import { seedStarterHabits } from "./starterHabits";
import { ensureStarterMono, seedStarterMonos, starterMonoId } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";
import { WORKFLOW_COACH_MONO } from "./workflowCoachMono";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const files = new Map<string, string>();
const get = (id: string, path: string) => files.get(`${id}/${path}`);
const put = (id: string, path: string, text: string) => files.set(`${id}/${path}`, text);
const done = (): string[] => JSON.parse(localStorage.getItem(MERGED_MONOS_KEY) ?? "[]");
const prepare = vi.fn(async (id: string) => saveMonoSessionId(id, "prepared-" + id));
let failSave: string | undefined;
const hashes = { ...OLD_SOUL_HASHES };

beforeEach(() => {
  localStorage.clear();
  files.clear();
  failSave = undefined;
  prepare.mockClear();
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === "move_in_status") return { sourceFound: false };
    const { mono, path } = args;
    const text = get(mono, path) ?? null;
    const hash = soulHash(text ?? "");
    if (command === "mono_read") return { text, hash };
    if (command === "mono_load") {
      const prefix = mono + "/memory/";
      return {
        soul: get(mono, "SOUL.md") ?? null,
        memory: get(mono, "MEMORY.md") ?? "",
        topics: [...files.keys()].filter((key) =>
          key.startsWith(prefix) && key !== prefix + "archive.md",
        ).map((key) => key.slice(prefix.length, -3)),
      };
    }
    if (command === "mono_save") {
      if (failSave === mono + "/" + path) throw new Error("disk full");
      if (args.expectedHash !== hash) throw "conflict";
      put(mono, path, args.text);
      return soulHash(args.text);
    }
    throw new Error(command);
  });
});

afterEach(() => {
  vi.restoreAllMocks();
  Object.assign(OLD_SOUL_HASHES, hashes);
});

function habit(name: string, time = "16:00") {
  return {
    ...newHabit({
      name, instructions: "Report only",
      schedule: habitSchedule({ kind: "weekly", dayOfWeek: 5, time }),
    }, 1000),
    enabled: false,
    runtimeMode: "supervised" as const,
    lastRunAt: 1234,
    runs: [{ at: 1233, durationMs: 1, outcome: "quiet" as const }],
  };
}

async function launch() {
  await seedStarterMonos();
  await applyReadableMonos();
  await mergeStarterMonos(prepare);
  await seedStarterHabits(prepare);
}

it("seeds four Monos and three weekly habits once through the launch sequence", async () => {
  await launch();
  await launch();
  expect(listMonos().map((mono) => mono.name)).toEqual(["New Project", "Coach", "Mac Cleanup", "Fixer"]);
  expect(await Promise.all(listMonos().map(async ({ id }) =>
    (await loadHabits(id)).map((entry) => entry.name),
  ))).toEqual([[], ["Weekly workflow review"], ["Disk check"], ["Worktree check"]]);
  expect(prepare).toHaveBeenCalledTimes(3);
});

it("combines all seven histories, files, projects and workers once under concurrent launches", async () => {
  const old = [KICKOFF_MONO, MONO_MAKER, SWEEP_MONO, DOJO_MONO, GRAFT_MONO, AUDITOR_MONO, WORKFLOW_COACH_MONO];
  await seedStarterMonos(old);
  const [kickoff, maker, sweep, dojo, graft, audit, workflow] = old.map((s) => starterMonoId(s)!);
  const entries = old.map((spec) => {
    const id = starterMonoId(spec)!;
    updateMono(id, (mono) => ({
      ...mono, sessionId: "active-" + id, projects: ["/shared", "/" + id], useSidebarFolders: true,
    }));
    rememberPastChat(id, { id: "past-" + id, title: "Earlier", at: 42 });
    rememberMonoWorkers(id, ["worker-" + id]);
    put(id, "SOUL.md", defaultSoul(spec.soul));
    put(id, "MEMORY.md", "Remember " + id);
    const entry = habit(spec === GRAFT_MONO ? "Worktree check" : spec.name);
    put(id, "habits.json", serializeHabits([entry]));
    return entry;
  });
  saveOpenMono(graft);
  saveSessionFolders("/shared", [
    { id: "git", name: "Git Fixer", sessionIds: ["worker-" + graft], collapsed: false },
    { id: "audit", name: "Code Audit", sessionIds: ["worker-" + audit], collapsed: true },
  ]);
  localStorage.setItem("monocode.starterHabits.v1", JSON.stringify([
    graft + ":worktrees", workflow + ":review", sweep + ":disk",
  ]));
  put(dojo, "memory/learning.md", "Prefer five-minute drills");
  put(maker, "memory/archive.md", "Retired a helper");
  await Promise.all([launch(), launch()]);
  expect(listMonos().map((m) => m.id)).toEqual([kickoff, workflow, sweep, audit]);
  expect(starterMonoId(FIXER_MONO)).toBe(audit);
  expect(starterMonoId(COACH_MONO)).toBe(workflow);
  expect(done().sort()).toEqual([graft, dojo, maker].sort());
  expect(loadOpenMono()).toBe(audit);
  expect(loadSessionFolders("/shared")).toEqual([{
    id: "audit", name: "Fixer", sessionIds: ["worker-" + audit, "worker-" + graft], collapsed: true,
  }]);
  for (const [id, spec, indices] of [
    [audit, FIXER_MONO, [5, 4]],
    [workflow, COACH_MONO, [6, 3, 1]],
    [kickoff, KICKOFF_MONO, [0]],
    [sweep, SWEEP_MONO, [2]],
  ] as const) {
    const ids = indices.map((i) => JSON.parse(localStorage.getItem(old[i].key)!).id);
    expect(findMono(id)).toMatchObject({
      name: spec.name, job: spec.job, mascot: spec.mascot, sessionId: "active-" + id,
      instructions: spec.soul, projects: ["/shared", ...ids.map((key) => "/" + key)],
    });
    expect(isStarterMono(id)).toBe(true);
    expect(await loadHabits(id)).toEqual(indices.map((i) => entries[i]));
    expect(rememberMonoWorkers(id, [])).toEqual(ids.map((key) => "worker-" + key));
    expect(pastChats(id).map((chat) => chat.id).sort()).toEqual([
      ...ids.map((key) => "past-" + key), ...ids.slice(1).map((key) => "active-" + key),
    ].sort());
    expect(get(id, "MEMORY.md")).toContain("Remember " + id);
    expect(get(id, "memory/Previous instructions.md")).toBeUndefined();
    if (indices.length > 1) expect(get(id, "SOUL.md")).toBe(spec.soul);
    for (const i of indices.slice(1)) {
      const from = JSON.parse(localStorage.getItem(old[i].key)!).id;
      expect(findMono(from)).toBeUndefined();
      expect(isPastMonoChat("active-" + from)).toBe(true);
      expect(get(id, "MEMORY.md")).toContain(`## From ${old[i].name}\nRemember ${from}`);
      expect(get(from, "MEMORY.md")).toBe("Remember " + from);
      expect(pastChats(id)).toContainEqual({ id: "past-" + from, title: old[i].name + ": Earlier", at: 42 });
    }
  }
  expect(get(workflow, "memory/learning.md")).toContain("Prefer five-minute drills");
  expect(get(workflow, "memory/archive.md")).toContain("Retired a helper");
  const before = [readCurrentStorage(localStorage), [...files]];
  await launch();
  expect([readCurrentStorage(localStorage), [...files]]).toEqual(before);
});

it("promotes the first remaining Mono, including past a deleted legacy key, and never resurrects a group", async () => {
  const auditor = ensureStarterMono(AUDITOR_MONO)!;
  localStorage.setItem(AUDITOR_MONO.legacyKey!, JSON.stringify({ id: auditor }));
  const graft = ensureStarterMono(GRAFT_MONO)!;
  const dojo = ensureStarterMono(DOJO_MONO)!;
  const maker = ensureStarterMono(MONO_MAKER)!;
  removeMono(auditor);
  removeMono(ensureStarterMono(WORKFLOW_COACH_MONO)!);
  saveMonoSessionId(dojo, "my-chat");
  await seedStarterMonos();
  await mergeStarterMonos();
  expect(starterMonoId(FIXER_MONO)).toBe(graft);
  expect(starterMonoId(COACH_MONO)).toBe(dojo);
  expect(findMono(dojo)).toMatchObject({ sessionId: "my-chat", name: "Coach", color: COACH_MONO.color });
  expect(done()).toEqual([maker]);
  removeMono(dojo);
  removeMono(graft);
  await launch();
  expect(listMonos().map((mono) => mono.name)).toEqual(["New Project", "Mac Cleanup"]);
});

it("keeps customized survivor instructions, colors and subsequent renames, archiving both donor texts", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  put(id, "SOUL.md", "Keep my code style.");
  updateMono(id, (mono) => ({ ...mono, color: "#abc123" }));
  put(from, "SOUL.md", "Do not touch my remote.");
  updateMono(from, (mono) => ({ ...mono, instructions: "My earlier draft." }));
  await mergeStarterMonos();
  expect(findMono(id)).toMatchObject({ color: "#abc123", instructions: get(id, "SOUL.md") });
  expect(get(id, "SOUL.md")).toMatch(/^Keep my code style\.\n\n## Also now\n.*merge conflicts/);
  expect(get(id, "memory/Previous instructions.md")).toContain("Do not touch my remote.");
  expect(get(id, "memory/Previous instructions.md")).toContain("My earlier draft.");
  updateMono(id, (mono) => ({ ...mono, name: "My helper" }));
  put(id, "SOUL.md", "A later edit.");
  await mergeStarterMonos();
  expect(findMono(id)?.name).toBe("My helper");
  expect(get(id, "SOUL.md")).toBe("A later edit.");
});

it("keeps both full past chat lists and archives dated and handwritten overflow before trimming", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  for (const owner of [id, from]) {
    for (let at = 0; at < 50; at++)
      rememberPastChat(owner, { id: owner + at, title: "Prior", at });
  }
  saveMonoSessionId(from, "active");
  put(from, "habits.json", serializeHabits([{ ...habit("Live check"), enabled: true }]));
  put(id, "MEMORY.md", "- 2020-01-01 · older note\nMy notes");
  put(from, "MEMORY.md", "日".repeat(MEMORY_MAX_BYTES / 3) + "\nLast note");
  failSave = id + "/MEMORY.md";
  await mergeStarterMonos();
  expect(findMono(from)).toBeDefined();
  expect(await loadHabits(id)).toEqual([]);
  expect(done()).toEqual([]);
  failSave = undefined;
  await mergeStarterMonos();
  expect(pastChats(id)).toHaveLength(101);
  expect(memoryWithinBudget(get(id, "MEMORY.md")!).droppedLines).toBe(0);
  expect(get(id, "MEMORY.md")).toContain("My notes");
  const archive = get(id, "memory/archive.md")!;
  expect(archive.match(/older note/g)).toHaveLength(1);
  expect(archive).toContain("日".repeat(MEMORY_MAX_BYTES / 3));
  expect(archive).toContain("Last note");
  expect(done()).toEqual([from]);
});

it("does not retire a source after a failed habit write or unreadable file and retries without duplicating chats", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  saveMonoSessionId(from, "git-chat");
  const check = habit("Worktree check");
  const later = habit("Worktree check", "17:00");
  put(from, "habits.json", serializeHabits([check, later]));
  const existing = habit(check.name);
  put(id, "habits.json", serializeHabits([existing]));
  failSave = id + "/habits.json";
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeDefined();
  expect(done()).toEqual([]);
  expect(prepare).toHaveBeenCalledWith(id);
  failSave = undefined;
  put(from, "habits.json", "broken");
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeDefined();
  put(from, "habits.json", serializeHabits([check, later]));
  await launch();
  expect(done()).toEqual([from]);
  expect(pastChats(id)).toHaveLength(1);
  expect(await loadHabits(id)).toEqual([existing, later]);
});

it("keeps a renamed and paused Worktree check and does not seed a second check", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  const check = habit("My Friday report");
  put(from, "habits.json", serializeHabits([check]));
  localStorage.setItem("monocode.starterHabits.v1", JSON.stringify([from + ":worktrees"]));
  await launch();
  expect(await loadHabits(id)).toEqual([check]);
  expect(findMono(id)?.sessionId).toBe("prepared-" + id);
  expect(prepare).not.toHaveBeenCalledWith(from);
});

it("leaves unreadable chat history intact for a later retry", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  saveMonoSessionId(from, "current");
  localStorage.setItem("monocode:mono-past-chats", "{broken");
  await mergeStarterMonos();
  expect(localStorage.getItem("monocode:mono-past-chats")).toBe("{broken");
  expect(findMono(from)).toBeDefined();
  expect(done()).toEqual([]);
  localStorage.setItem("monocode:mono-past-chats", "{}");
  await mergeStarterMonos();
  expect(pastChats(id).map((chat) => chat.id)).toEqual(["current"]);
});

it.each(["history", "marker", "removal"])("retries a rejected %s write without running two copies", async (step) => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  saveMonoSessionId(from, "old-chat");
  const active = { ...habit("Friday"), enabled: true };
  put(from, "habits.json", serializeHabits([active]));
  put(from, "MEMORY.md", "Only once");
  const storage = localStorage;
  const write = storage.setItem.bind(storage);
  const spy = vi.spyOn(storage, "setItem").mockImplementation((key, value) => {
    if ((step === "history" && key === "monocode:mono-past-chats") ||
        (step === "marker" && key === MERGED_MONOS_KEY) ||
        (step === "removal" && key === ROSTER_KEY && !value.includes(from)))
      throw new Error("storage blocked");
    write(key, value);
  });
  await mergeStarterMonos(prepare);
  spy.mockRestore();
  expect(findMono(from)).toBeDefined();
  expect(done()).toEqual([]);
  expect(await loadHabits(id)).toEqual([]);
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeUndefined();
  expect(done()).toEqual([from]);
  expect(await loadHabits(id)).toEqual([active]);
  expect(pastChats(id)).toHaveLength(1);
  expect(get(id, "MEMORY.md")?.match(/Only once/g)).toHaveLength(1);
});

it("adopts another import after the original starter ids have been retired", async () => {
  const previous = ensureStarterMono(GRAFT_MONO)!;
  localStorage.setItem(GRAFT_MONO.legacyKey!, JSON.stringify({ id: previous }));
  await launch();
  const id = starterMonoId(FIXER_MONO)!;
  const old = {
    [GRAFT_MONO.key]: JSON.stringify({ id: "another" }),
    [ROSTER_KEY]: JSON.stringify([{
      id: "another", name: "Git Fixer", sessionId: "another-chat", projects: [],
      mascot: "branch", color: GRAFT_MONO.color, instructions: GRAFT_MONO.soul,
    }]),
  };
  invoke.mockResolvedValueOnce(Object.entries(old))
    .mockResolvedValueOnce({ counts: {}, parked: [], skipped: [], dryRun: false });
  await runMoveIn();
  await launch();
  expect(listMonos()).toHaveLength(4);
  expect(pastChats(id).map((chat) => chat.id)).toEqual(["another-chat"]);
  expect(done()).toEqual([previous, "another"]);
});

it.each(["legacy", "current", "unkeyed"])("merges old names and wrapped stock souls from %s move-in twice", async (keys) => {
  await seedStarterMonos();
  await applyReadableMonos();
  await mergeStarterMonos();
  const local = starterMonoId(KICKOFF_MONO)!;
  rememberPastChat(local, { id: "my-chat", title: "Keep", at: 12 });
  rememberMonoWorkers(local, ["my-worker"]);
  const old: Record<string, string> = {};
  const rows = [
    [AUDITOR_MONO, "Auditor", "owl"],
    [GRAFT_MONO, "Graft", "crab"],
    [DOJO_MONO, "Dojo", "belt"],
    [MONO_MAKER, "Maker", "anvil"],
  ] as const;
  old[ROSTER_KEY] = JSON.stringify(rows.map(([spec, name, mascot]) => {
    const id = "old-" + name;
    if (keys !== "unkeyed")
      old[keys === "legacy" ? spec.legacyKey! : spec.key] = JSON.stringify({ id });
    const instructions = "You are " + name + ". Previous stock.";
    OLD_SOUL_HASHES[spec.key] = soulHash(instructions);
    put(id, "SOUL.md", defaultSoul(instructions));
    return { id, name, mascot, color: spec.color, sessionId: id + "-chat", projects: [] };
  }));
  old[MERGED_MONOS_KEY] = JSON.stringify(["old-Graft"]);
  old[keys === "legacy" ? "monocode.fork.monoPastConversations" : "monocode:mono-past-chats"] =
    JSON.stringify({ "old-Graft": [{ id: "prior", title: "Prior", at: 1 }] });
  old["monocode:mono-worker-ids"] = JSON.stringify({ "old-Graft": ["their-worker"] });
  for (let round = 0; round < 2; round++) {
    invoke.mockResolvedValueOnce(Object.entries(old))
      .mockResolvedValueOnce({ counts: {}, parked: [], skipped: [], dryRun: false });
    await runMoveIn();
    await launch();
    expect(listMonos()).toHaveLength(4);
  }
  expect(starterMonoId(FIXER_MONO)).toBe("old-Auditor");
  expect(get("old-Auditor", "SOUL.md")).toBe(FIXER_MONO.soul);
  expect(pastChats("old-Auditor").map((c) => c.id)).toEqual(["old-Graft-chat", "prior"]);
  expect(pastChats(local).map((c) => c.id)).toEqual(["my-chat"]);
  expect(rememberMonoWorkers("old-Auditor", [])).toEqual(["their-worker"]);
  expect(rememberMonoWorkers(local, [])).toEqual(["my-worker"]);
  expect(pastChats(starterMonoId(COACH_MONO)!).map((c) => c.id).sort()).toEqual([
    "old-Dojo-chat", "old-Maker-chat",
  ]);
  expect(done().sort()).toEqual(["old-Dojo", "old-Graft", "old-Maker"]);
});

it("keeps a donor habit with the same name and time but a different job", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  const mine = habit("Worktree check");
  const theirs = { ...habit("Worktree check"), instructions: "Also list stale branches" };
  put(id, "habits.json", serializeHabits([mine]));
  put(from, "habits.json", serializeHabits([theirs]));
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeUndefined();
  expect((await loadHabits(id)).map((entry) => entry.instructions))
    .toEqual(["Report only", "Also list stale branches"]);
});

it("waits for the next launch when a donor habit is paused during the copy", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  const check = { ...habit("Worktree check"), enabled: true };
  put(from, "habits.json", serializeHabits([check]));
  put(from, "MEMORY.md", "- Fixed a merge in March");
  const base = invoke.getMockImplementation()!;
  let paused = false;
  invoke.mockImplementation(async (command, args) => {
    const result = await base(command, args);
    // The user pauses the habit while its memory is being copied over.
    if (!paused && command === "mono_save" && args.mono === id && args.path === "MEMORY.md") {
      paused = true;
      put(from, "habits.json", serializeHabits([{ ...check, enabled: false }]));
    }
    return result;
  });
  await mergeStarterMonos(prepare);
  expect(paused).toBe(true);
  expect(findMono(from)).toBeDefined();
  expect(done()).toEqual([]);
  expect(await loadHabits(id)).toEqual([]);
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeUndefined();
  expect((await loadHabits(id)).map((entry) => entry.enabled)).toEqual([false]);
});

it("undoes the copy when a donor habit is paused while the copy is saved", async () => {
  const id = ensureStarterMono(AUDITOR_MONO)!;
  const from = ensureStarterMono(GRAFT_MONO)!;
  const check = { ...habit("Worktree check"), enabled: true };
  put(from, "habits.json", serializeHabits([check]));
  const base = invoke.getMockImplementation()!;
  let paused = false;
  invoke.mockImplementation(async (command, args) => {
    const result = await base(command, args);
    if (!paused && command === "mono_save" && args.mono === id && args.path === "habits.json") {
      paused = true;
      put(from, "habits.json", serializeHabits([{ ...check, enabled: false }]));
    }
    return result;
  });
  await mergeStarterMonos(prepare);
  expect(paused).toBe(true);
  expect(findMono(from)).toBeDefined();
  expect(await loadHabits(id)).toEqual([]);
  await mergeStarterMonos(prepare);
  expect(findMono(from)).toBeUndefined();
  expect((await loadHabits(id)).map((entry) => entry.enabled)).toEqual([false]);
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { mapLocalStorage } from "../../moveIn/model/mapLocalStorage";
import { readCurrentStorage, runMoveIn } from "../../moveIn/model/moveIn";
import { isRebuildStorageKey } from "../../moveIn/model/rebuildKeys";
import { loadSessionFolders, saveSessionFolders } from "../../sessions/model/sessionFolders";
import {
  findMono,
  listMonos,
  MONO_COLORS,
  ROSTER_KEY,
  saveMonoName,
  saveRoster,
} from "../model/mono";
import { rememberMonoWorkers } from "../model/monoContributions";
import { AUDITOR_MONO } from "./auditorMono";
import { DOJO_MONO } from "./dojoMono";
import { GRAFT_MONO } from "./graftMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { isOldSoul, OLD_SOUL_HASHES, soulHash } from "./oldStarterSouls";
import { SWEEP_MONO } from "./sweepMono";
import { seedStarterMonos, starterMonoId } from "./starterMono";
import { applyReadableMonos, readableSoul } from "./readableMonos";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

const key = "monocode.readableMonos.v1";
const graft = { id: "g", name: "Graft", mascot: "crab", projects: ["/repo"], color: "#abcdef" };
const stylist = { ...graft, id: "s", name: "Stylist", mascot: "beret" };
const meter = { ...graft, id: "m", name: "Meter", mascot: "invader" };
const legacy = [
  [KICKOFF_MONO, "Kickoff", "rocket"],
  [MONO_MAKER, "Maker", "anvil"],
  [SWEEP_MONO, "Sweep", "broom"],
  [DOJO_MONO, "Dojo", "belt"],
  [GRAFT_MONO, "Graft", "crab"],
  [AUDITOR_MONO, "Auditor", "owl"],
] as const;

beforeEach(() => {
  localStorage.clear();
  invoke.mockReset().mockImplementation(async (command: string) => {
    if (command === "mono_read") return { text: null, hash: "missing" };
    throw new Error(command);
  });
});
afterEach(() => vi.unstubAllGlobals());

it("changes only the first identity and whole names with an article, once", () => {
  const original =
    "# Soul\r\n You are Graft.\r\nYou are Grafting.\nYou are Graft, here.\nYou are Graft.\n";
  const text =
    original + "The Stylist, the Stylist. Stylist, the Stylists, the Graft, the Meter.  \n";
  const updated = readableSoul(text, "Graft", "Git Fixer");
  expect(updated).toBe(
    original.replace("Graft, here", "Git Fixer (the user may still call you Graft), here") +
      "The Logo Maker, the Logo Maker. Stylist, the Stylists, the Graft, the AI Usage.  \n",
  );
  expect(readableSoul(updated, "Graft", "Git Fixer")).toBe(updated);
  expect(readableSoul("You are the Mono Maker. Go.", "Mono Maker", "Mono Builder")).toBe(
    "You are the Mono Builder (the user may still call you Mono Maker). Go.",
  );
  expect(readableSoul("You are Graft here", "Graft", "Git Fixer")).toBe(
    "You are Git Fixer (the user may still call you Graft) here",
  );
});

it("preserves custom fields and only updates references to other matching Monos", async () => {
  const original = {
    ...graft,
    name: "  Graft ",
    sessionId: "chat",
    job: "Custom job",
    extra: "keep",
    instructions: "# Soul\nYou are Graft. The Stylist, the Meter.",
  };
  saveRoster([original, stylist, { ...meter, mascot: "cat" }]);
  await applyReadableMonos();
  expect(JSON.parse(localStorage.getItem(ROSTER_KEY)!)[0]).toEqual({
    ...original,
    name: "Git Fixer",
    mascot: "branch",
    instructions:
      "# Soul\nYou are Git Fixer (the user may still call you Graft). The Logo Maker, the Meter.",
  });
  expect(findMono("s")).toEqual({
    ...stylist,
    name: "Logo Maker",
    mascot: "palette",
    job: "Designs project logos",
  });
  expect(findMono("m")).toEqual({ ...meter, mascot: "cat" });
  expect(invoke.mock.calls.map(([command]) => command)).toEqual(["mono_read", "mono_read"]);
});

it("leaves collisions and other looks alone and remembers even skipped ids", async () => {
  const taken = { ...graft, id: "taken", name: "Git Fixer" };
  const custom = { ...stylist, name: "Studio" };
  saveRoster([graft, taken, custom, meter]);
  await applyReadableMonos();
  expect(listMonos().slice(0, 3)).toEqual([graft, taken, custom]);
  expect(findMono("m")).toEqual({
    ...meter,
    name: "AI Usage",
    mascot: "battery",
    job: "Tracks your AI usage",
  });
  expect(isRebuildStorageKey(key)).toBe(true);
  expect(JSON.parse(localStorage.getItem(key)!).sort()).toEqual(["g", "m", "s", "taken"]);
  saveRoster([graft, stylist, meter, { ...graft, id: "new", name: "Dojo", mascot: "belt" }]);
  await applyReadableMonos();
  expect(listMonos().slice(0, 3)).toEqual([graft, stylist, meter]);
  expect(findMono("new")).toMatchObject({ name: "Coding Coach", color: graft.color });
});

it("reapplies the identity after a file conflict before changing the roster", async () => {
  saveRoster([graft]);
  let text = "You are Graft.";
  let hash = "first";
  invoke.mockImplementation(async (command, args) => {
    expect(args.path).toBe("SOUL.md");
    if (command === "mono_read") return { text, hash };
    expect(command).toBe("mono_save");
    expect(args.expectedHash).toBe(hash);
    expect(findMono("g")?.name).toBe("Graft");
    if (hash === "first") {
      text += "\nAdded elsewhere.";
      hash = "second";
      throw "conflict";
    }
    text = args.text;
    return "saved";
  });
  await applyReadableMonos();
  expect(text).toBe("You are Git Fixer (the user may still call you Graft).\nAdded elsewhere.");
  expect(findMono("g")?.name).toBe("Git Fixer");
});

it("preserves changes made while reading files, even outside the configuration lock", async () => {
  saveRoster([graft, stylist]);
  invoke.mockImplementationOnce(async () => {
    saveRoster([
      { ...graft, projects: ["/new"], sessionId: "new" },
      { ...stylist, name: "Studio" },
    ]);
    return { text: null, hash: "missing" };
  });
  await applyReadableMonos();
  expect(findMono("g")).toMatchObject({
    name: "Git Fixer",
    projects: ["/new"],
    sessionId: "new",
  });
  expect(findMono("s")).toEqual({ ...stylist, name: "Studio" });
  expect(invoke).toHaveBeenCalledOnce();
});

it("retries only failed saves and respects later renames even with the same mascot", async () => {
  saveRoster([graft, { ...graft, id: "k", name: "Kickoff", mascot: "rocket" }]);
  invoke
    .mockImplementationOnce(async () => ({ text: "You are Graft.", hash: "a" }))
    .mockImplementationOnce(async () => {
      throw new Error("write failed");
    });
  await applyReadableMonos();
  expect(JSON.parse(localStorage.getItem(key)!)).toEqual(["k"]);
  expect(findMono("g")).toEqual(graft);
  expect(findMono("k")?.name).toBe("New Project");
  saveMonoName("k", "Kickoff");
  await applyReadableMonos();
  expect(findMono("k")?.name).toBe("Kickoff");
  expect(findMono("g")?.name).toBe("Git Fixer");
});

it("only renames a matching sidebar folder containing the Mono's own sessions", async () => {
  saveRoster([{ ...graft, projects: ["/repo", "/other"], useSidebarFolders: true }]);
  rememberMonoWorkers("g", ["worker"]);
  const folder = { id: "folder", name: "Graft", sessionIds: ["worker"], collapsed: true };
  saveSessionFolders("/repo", [folder]);
  saveSessionFolders("/other", [{ ...folder, sessionIds: ["unrelated"] }]);
  await applyReadableMonos();
  expect(loadSessionFolders("/repo")).toEqual([{ ...folder, name: "Git Fixer" }]);
  expect(loadSessionFolders("/other")[0].name).toBe("Graft");
});

it("tolerates a broken marker or blocked storage", async () => {
  saveRoster([graft]);
  localStorage.setItem(key, "{");
  await applyReadableMonos();
  expect(findMono("g")?.name).toBe("Git Fixer");
  vi.stubGlobal("localStorage", {
    getItem() {
      throw new Error("blocked");
    },
  });
  await expect(applyReadableMonos()).resolves.toBeUndefined();
});

const shippedHashes = { ...OLD_SOUL_HASHES };
afterEach(() => Object.assign(OLD_SOUL_HASHES, shippedHashes));

/** The shipped texts are long, so stand-ins take their place as the known ones. */
function oldSeeds() {
  const seeds = legacy.map(([spec, name, mascot], index) => {
    const id = `seed-${index}`;
    const instructions = `You are ${name === "Maker" ? "the Mono Maker" : name}. Old text.`;
    OLD_SOUL_HASHES[spec.key] = soulHash(instructions);
    localStorage.setItem(spec.key, JSON.stringify({ id }));
    return {
      id,
      name,
      mascot,
      color: spec === DOJO_MONO ? MONO_COLORS[2] : spec.color,
      projects: [],
      instructions,
    };
  });
  saveRoster(seeds);
  return seeds;
}

it.each([true, false])(
  "moves over old seeds with names already migrated = %s",
  async (first) => {
    const seeds = oldSeeds();
    const old: Record<string, string> = {};
    const imported = seeds.map(({ instructions: _, ...seed }, i) => {
      const id = `old-${i}`;
      old[legacy[i][0].legacyKey!] = JSON.stringify({ id });
      return {
        ...seed,
        id,
        sessionId: `chat-${i}`,
        projects: [`/project-${i}`],
        name: seed.name === "Maker" ? "Mono Maker" : seed.name,
      };
    });
    old[ROSTER_KEY] = JSON.stringify(imported);
    old[key] = JSON.stringify(imported.map((m) => m.id));
    if (first) {
      await applyReadableMonos();
      expect(listMonos().map((m) => m.instructions)).toEqual(legacy.map(([spec]) => spec.soul));
    }
    invoke
      .mockResolvedValueOnce(Object.entries(old))
      .mockResolvedValueOnce({ counts: {}, parked: [], skipped: [], dryRun: false });
    await runMoveIn();
    await seedStarterMonos();
    await applyReadableMonos();
    // The old app never had a Workflow Coach, so the launch adds it last.
    expect(listMonos().map((m) => m.name).slice(legacy.length)).toEqual(["Workflow Coach"]);
    expect(listMonos().slice(0, legacy.length)).toEqual(
      legacy.map(([spec], i) => ({
        ...imported[i],
        name: spec.name,
        job: spec.job,
        mascot: spec.mascot,
        color: spec.color,
      })),
    );
    expect(legacy.map(([spec]) => starterMonoId(spec))).toEqual(imported.map((m) => m.id));
  },
);

it("knows the old texts by exact fingerprint", () => {
  expect(soulHash("")).toBe("811c9dc5:0");
  expect(soulHash("a")).toBe("e40c292c:1");
  expect(Object.keys(OLD_SOUL_HASHES).sort()).toEqual(legacy.map(([spec]) => spec.key).sort());
  for (const [spec] of legacy) expect(isOldSoul(spec.key, spec.soul)).toBe(false);
});

it("keeps lines the user added to a starter's old text", async () => {
  const seeds = oldSeeds();
  saveRoster([{ ...seeds[4], instructions: seeds[4].instructions + "\nNever touch /work." }]);
  await applyReadableMonos();
  expect(listMonos()[0]).toMatchObject({
    name: "Git Fixer",
    instructions:
      "You are Git Fixer (the user may still call you Graft). Old text.\nNever touch /work.",
  });
});

it("keeps old seeds with custom settings, colors or instructions", () => {
  const seeds = oldSeeds();
  const changed = seeds.map((seed, i) => ({
    ...seed,
    ...[
      { name: "Own" },
      { mascot: "cat" },
      { color: "#123456" },
      { projects: ["/repo"] },
      { instructions: seeds[i].instructions + " Mine." },
      { sessionId: "chat" },
    ][i],
  }));
  saveRoster(changed);
  const old = Object.fromEntries(legacy.map(([spec]) => [spec.legacyKey!, '{"id":"gone"}']));
  const mapped = mapLocalStorage(old, readCurrentStorage(localStorage));
  expect(mapped.writes[ROSTER_KEY]).toBeUndefined();
});

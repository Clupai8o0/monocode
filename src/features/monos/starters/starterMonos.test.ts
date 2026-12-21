// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createMono,
  findMono,
  listMonos,
  MONO_COLORS,
  MONO_JOB_MAX,
  removeMono,
  ROSTER_KEY,
  updateMono,
} from "../model/mono";
import { findMascot } from "../../projects/model/projectMascots";
import { mapLocalStorage } from "../../moveIn/model/mapLocalStorage";
import { AUDITOR_MONO } from "./auditorMono";
import { COACH_MONO, COACH_SOUL } from "./coachMono";
import { DOJO_FOLDER, DOJO_MONO } from "./dojoMono";
import { FIXER_MONO, FIXER_SOUL } from "./fixerMono";
import { KICKOFF_MONO, KICKOFF_SOUL } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { SWEEP_MONO, SWEEP_SOUL } from "./sweepMono";
import { WORKFLOW_COACH_MONO } from "./workflowCoachMono";
import { isStarterMono, STARTER_MONOS } from "./allStarterMonos";
import { monoShowsIn } from "./monoShowsIn";
import { DEFAULT_PROJECTS_PARENT } from "./projectFolders";
import {
  ensureStarterMono,
  seedStarterMonos,
  starterMonoId,
} from "./starterMono";

const APP = "/Users/sam/projects/app";
const SITE = "/Users/sam/projects/site";

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("starter Monos", () => {
  async function moveIn(old: Record<string, string>) {
    const current: Record<string, string> = {};
    const specs = [...STARTER_MONOS, MONO_MAKER];
    const keys = specs.flatMap((s) => s.legacyKey ? [s.key, s.legacyKey] : [s.key]);
    for (const key of [ROSTER_KEY, ...keys]) {
      const value = localStorage.getItem(key);
      if (value !== null) current[key] = value;
    }
    const { writes } = mapLocalStorage(old, current);
    for (const [key, value] of Object.entries(writes)) localStorage.setItem(key, value);
    await seedStarterMonos();
  }

  it("replaces only untouched seeds on move-in and remembers old deletions", async () => {
    await seedStarterMonos();
    const old = {
      [KICKOFF_MONO.legacyKey!]: '{"id":"old-kickoff"}',
      [MONO_MAKER.legacyKey!]: '{"id":"old-maker"}',
      [SWEEP_MONO.legacyKey!]: '{"id":"deleted"}',
      [ROSTER_KEY]: JSON.stringify([
        { id: "old-kickoff", name: "Kickoff", sessionId: "chat" },
        { id: "old-maker", name: "Mono Maker" },
      ]),
    };
    await moveIn(old);
    await moveIn(old);
    expect(listMonos().map((m) => m.name)).toEqual([
      "Kickoff", "Mono Maker", "Coach", "Fixer",
    ]);
    expect(starterMonoId(KICKOFF_MONO)).toBe("old-kickoff");
    expect(starterMonoId(MONO_MAKER)).toBe("old-maker");
    expect(starterMonoId(SWEEP_MONO)).toBeUndefined();
  });

  it("keeps edited and chatted-with starters when moving in", async () => {
    await seedStarterMonos();
    const kickoff = starterMonoId(KICKOFF_MONO)!;
    const maker = ensureStarterMono(MONO_MAKER)!;
    updateMono(kickoff, (mono) => ({ ...mono, sessionId: "mine" }));
    updateMono(maker, (mono) => ({ ...mono, color: "#abcdef" }));
    await moveIn({
      [KICKOFF_MONO.legacyKey!]: '{"id":"old-kickoff"}',
      [MONO_MAKER.legacyKey!]: '{"id":"deleted"}',
      [ROSTER_KEY]: '[{"id":"old-kickoff","name":"Kickoff"}]',
    });
    expect(findMono(kickoff)?.sessionId).toBe("mine");
    expect(findMono(maker)?.color).toBe("#abcdef");
    expect(starterMonoId(KICKOFF_MONO)).toBe("old-kickoff");
  });

  it("seeds all four once in rail order, with their new keys, looks, souls and no projects", async () => {
    expect(DEFAULT_PROJECTS_PARENT).toBe("~/Documents/projects");
    expect(DOJO_FOLDER).toBe("~/Documents/projects/dojo");

    await seedStarterMonos(STARTER_MONOS);
    await seedStarterMonos();

    const roster = listMonos();
    expect(roster).toHaveLength(4);
    expect(roster.map((mono) => mono.name)).toEqual([
      "New Project",
      "Coach",
      "Mac Cleanup",
      "Fixer",
    ]);

    expect(KICKOFF_MONO.key).toBe("monocode.starter.kickoff");
    expect(MONO_MAKER.key).toBe("monocode.starter.maker");
    expect(SWEEP_MONO.key).toBe("monocode.starter.sweep");
    expect(DOJO_MONO.key).toBe("monocode.starter.dojo");
    expect(FIXER_MONO.key).toBe(AUDITOR_MONO.key);
    expect(FIXER_MONO.legacyKey).toBe(AUDITOR_MONO.legacyKey);
    expect(COACH_MONO.key).toBe(WORKFLOW_COACH_MONO.key);
    expect(AUDITOR_MONO.key).toBe("monocode.starter.auditor");
    expect(WORKFLOW_COACH_MONO.key).toBe("monocode.starter.workflowCoach");

    const kickoff = findMono(starterMonoId(KICKOFF_MONO)!)!;
    expect(kickoff).toMatchObject({
      name: "New Project",
      job: "Starts new projects",
      mascot: "rocket",
      color: MONO_COLORS[2],
      projects: [],
      instructions: KICKOFF_SOUL,
    });
    expect(findMono(starterMonoId(COACH_MONO)!)).toMatchObject({
      name: "Coach",
      job: "Coaching, workflows and new Monos",
      mascot: "cap",
      color: MONO_COLORS[7],
      projects: [],
      instructions: COACH_SOUL,
    });
    expect(findMono(starterMonoId(SWEEP_MONO)!)).toMatchObject({
      name: "Mac Cleanup",
      mascot: "broom",
      color: MONO_COLORS[3],
      projects: [],
      instructions: SWEEP_SOUL,
    });
    expect(findMono(starterMonoId(FIXER_MONO)!)).toMatchObject({
      name: "Fixer",
      job: "Fixes bugs and merge conflicts",
      mascot: "lens",
      color: MONO_COLORS[8],
      projects: [],
      instructions: FIXER_SOUL,
    });
    for (const soul of [COACH_SOUL, FIXER_SOUL])
      expect(new TextEncoder().encode(soul).length).toBeLessThan(7_000);

    for (const spec of STARTER_MONOS) {
      const id = starterMonoId(spec)!;
      expect(JSON.parse(localStorage.getItem(spec.key)!)).toEqual({ id });
      expect(isStarterMono(id)).toBe(true);
    }
  });

  it("gives every starter its own look and a one-line job", () => {
    for (const spec of STARTER_MONOS) {
      expect(findMascot(spec.mascot)?.name).toBe(spec.mascot);
      expect(spec.job.length).toBeGreaterThan(0);
      expect(spec.job.length).toBeLessThanOrEqual(MONO_JOB_MAX);
      expect(spec.soul).toMatch(new RegExp(`^You are (the )?${spec.name}( \\(|\\.)`));
    }
    for (const part of ["name", "mascot", "color"] as const) {
      expect(new Set(STARTER_MONOS.map((spec) => spec[part])).size).toBe(
        STARTER_MONOS.length,
      );
    }
  });

  it("preserves user edits on re-seeding and keeps deleted starters deleted", async () => {
    await seedStarterMonos(STARTER_MONOS);
    const fixerId = starterMonoId(FIXER_MONO)!;
    updateMono(fixerId, (current) => ({
      ...current,
      name: "My Fixer",
      instructions: "My rules",
      projects: [APP],
    }));

    await seedStarterMonos(STARTER_MONOS);
    expect(findMono(fixerId)).toMatchObject({
      name: "My Fixer",
      instructions: "My rules",
      projects: [APP],
    });
    expect(monoShowsIn(findMono(fixerId)!, SITE)).toBe(true);

    removeMono(fixerId);
    await seedStarterMonos(STARTER_MONOS);
    expect(starterMonoId(FIXER_MONO)).toBeUndefined();
    expect(ensureStarterMono(FIXER_MONO)).toBeUndefined();
    expect(listMonos()).toHaveLength(3);
  });

  it("honours old monocode.fork.* keys so imported profiles are neither doubled nor resurrected", async () => {
    const importedKickoff = createMono([APP]);
    updateMono(importedKickoff.id, (mono) => ({
      ...mono,
      name: "Kickoff",
      mascot: "rocket",
      instructions: "Custom kickoff",
    }));
    const importedMaker = createMono([]);
    updateMono(importedMaker.id, (mono) => ({
      ...mono,
      name: "Maker",
      mascot: "anvil",
    }));

    localStorage.setItem(
      "monocode.fork.kickoff",
      JSON.stringify({ id: importedKickoff.id }),
    );
    localStorage.setItem(
      "monocode.fork.monoMaker",
      JSON.stringify({ id: importedMaker.id }),
    );
    // Deleted in the old profile: its id is remembered under the fork key, not in the roster.
    localStorage.setItem(
      "monocode.fork.sweep",
      JSON.stringify({ id: "deleted-in-old-app" }),
    );

    expect(starterMonoId(KICKOFF_MONO)).toBe(importedKickoff.id);
    expect(starterMonoId(MONO_MAKER)).toBe(importedMaker.id);
    expect(starterMonoId(SWEEP_MONO)).toBeUndefined();

    await seedStarterMonos(STARTER_MONOS);

    // Two imported and two fresh. Deleted Sweep stays deleted.
    expect(listMonos()).toHaveLength(4);
    expect(starterMonoId(KICKOFF_MONO)).toBe(importedKickoff.id);
    expect(starterMonoId(MONO_MAKER)).toBe(importedMaker.id);
    expect(starterMonoId(SWEEP_MONO)).toBeUndefined();
    expect(findMono(importedKickoff.id)?.instructions).toBe("Custom kickoff");
    expect(JSON.parse(localStorage.getItem(KICKOFF_MONO.key)!)).toEqual({
      id: importedKickoff.id,
    });
    expect(isStarterMono(importedMaker.id)).toBe(false);
  });

  it("never creates a duplicate when a starter storage key holds corrupt JSON", () => {
    localStorage.setItem(DOJO_MONO.key, "{corrupt");
    expect(ensureStarterMono(DOJO_MONO)).toBeUndefined();
    expect(listMonos()).toHaveLength(0);
  });
});

// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  addMonoProject,
  findMono,
  listMonos,
  MONO_COLORS,
  monoForSession,
  removeMonoProject,
  saveMonoSessionId,
} from "../../monos/model/mono";
import {
  defaultSoul,
  MonoFileConflict,
  type AgentFilePath,
  type MonoFiles,
} from "../../monos/model/monoFiles";
import type { Habit } from "../../monos/model/monoHabits";
import { KICKOFF_MONO } from "../../monos/starters/kickoffMono";
import { MONO_MAKER } from "../../monos/starters/makerMono";
import { ensureStarterMono } from "../../monos/starters/starterMono";
import { PROJECT_MASCOTS } from "../../projects/model/projectMascots";
import { loadRecents, rememberProject } from "../../projects/model/recents";
import { newSession, type Session } from "../../sessions/model/session";
import { setHomeDir } from "../../../shared/lib/paths";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupMascots,
  TAB_GROUP_COLORS,
} from "../../workspace/model/tabGroups";
import { handleAgentApp, type AgentAppHost } from "./agentApp";

const HOME = "/Users/sam";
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
  localStorage.setItem("monocode:tab-group:key-version", "2");
  setHomeDir(HOME);
});

afterEach(() => {
  setHomeDir(undefined);
  vi.unstubAllGlobals();
});

function monoHost() {
  const souls = new Map<string, { text: string; version: number }>();
  const habits = new Map<string, Habit[]>();
  const folders = new Set<string>();
  const added: string[] = [];
  const habitRunIds = new Set<string>();

  const currentSoul = (monoId: string) => {
    let entry = souls.get(monoId);
    if (!entry) {
      entry = {
        text: defaultSoul(findMono(monoId)?.instructions),
        version: 0,
      };
      souls.set(monoId, entry);
    }
    return { text: entry.text, hash: `soul@${entry.version}` };
  };

  const agentFiles = vi.fn(
    async (monoId: string): Promise<MonoFiles> => {
      const soul = currentSoul(monoId);
      return {
        id: monoId,
        dir: `/data/monos/${monoId}`,
        soul: soul.text,
        soulHash: soul.hash,
        memory: "",
        memoryHash: "mem@0",
        memoryPath: `/data/monos/${monoId}/MEMORY.md`,
        topics: [],
      };
    },
  );

  const readAgentFile = vi.fn(
    async (monoId: string, path: AgentFilePath) => {
      if (path !== "SOUL.md") return { text: null, hash: "empty" };
      const entry = souls.get(monoId);
      return entry
        ? { text: entry.text, hash: `soul@${entry.version}` }
        : { text: null, hash: "soul@missing" };
    },
  );

  const writeAgentFile = vi.fn(
    async (
      monoId: string,
      path: AgentFilePath,
      text: string,
      expectedHash: string,
    ) => {
      if (path !== "SOUL.md") return "ok";
      const current = currentSoul(monoId);
      if (expectedHash !== current.hash) throw new MonoFileConflict();
      const prev = souls.get(monoId)!;
      const version = prev.version + 1;
      souls.set(monoId, { text, version });
      return `soul@${version}`;
    },
  );

  const createFolder = vi.fn(async (path: string) => {
    if (folders.has(path)) {
      throw new Error(
        `A file or folder "${path}" already exists at this location.`,
      );
    }
    folders.add(path);
  });

  const addProject = vi.fn((path: string) => {
    added.push(path);
    rememberProject(path);
  });

  const host = {
    isMono: (id: string) => !habitRunIds.has(id) && !!monoForSession(id),
    isHabitRun: (id: string) => habitRunIds.has(id),
    monoOf: (id: string) => {
      const mono = monoForSession(id);
      return mono && { id: mono.id, projects: mono.projects };
    },
    habits: {
      load: vi.fn(async (id: string) => habits.get(id) ?? []),
      update: vi.fn(
        async <T>(
          id: string,
          change: (list: Habit[]) => { habits: Habit[]; result: T },
        ) => {
          const next = change(habits.get(id) ?? []);
          habits.set(id, next.habits);
          return next.result;
        },
      ),
    },
    agentFiles,
    readAgentFile,
    writeAgentFile,
    createFolder,
    addProject,
  } as unknown as AgentAppHost;

  return {
    host,
    souls,
    habits,
    folders,
    added,
    habitRunIds,
    agentFiles,
    writeAgentFile,
    createFolder,
    addProject,
  };
}

function chatOf(
  monoId: string,
  mode: Session["runtimeMode"] = "full-access",
): Session {
  const session = newSession("claude", HOME, undefined, mode);
  saveMonoSessionId(monoId, session.id);
  return session;
}

describe("projects.create", () => {
  it("creates a new empty folder, adds it to recents and to the Mono's projects", async () => {
    const id = ensureStarterMono(KICKOFF_MONO)!;
    const chat = chatOf(id);
    const { host, added, folders, createFolder } = monoHost();

    const result = (await handleAgentApp(
      chat,
      "c1",
      "projects.create",
      { name: "jobbird" },
      host,
    )) as { project: string; name: string };

    const expected = "/Users/sam/Documents/projects/jobbird";
    expect(createFolder).toHaveBeenCalledWith(expected);
    expect(folders.has(expected)).toBe(true);
    expect(result.project).toBe(expected);
    expect(result.name).toBe("jobbird");
    expect(added).toEqual([expected]);
    expect(loadRecents()[0]?.path).toBe(expected);
    expect(findMono(id)?.projects).toEqual([expected]);
  });

  it("refuses an existing folder without adding it to recents or the Mono", async () => {
    const id = ensureStarterMono(KICKOFF_MONO)!;
    const chat = chatOf(id);
    const { host, folders, added } = monoHost();
    folders.add("/Users/sam/projects/existing");

    await expect(
      handleAgentApp(
        chat,
        "c-exists",
        "projects.create",
        { name: "existing", parent: "/Users/sam/projects" },
        host,
      ),
    ).rejects.toThrow(/already exists/i);

    expect(added).toEqual([]);
    expect(loadRecents()).toEqual([]);
    expect(findMono(id)?.projects).toEqual([]);
  });

  it("refuses bad names, bad parents, missing host hooks, and non-Mono sessions", async () => {
    const id = ensureStarterMono(KICKOFF_MONO)!;
    const chat = chatOf(id);
    const { host, createFolder, habitRunIds } = monoHost();
    const create = (input: Record<string, unknown>, source = chat) =>
      handleAgentApp(
        source,
        `c-${JSON.stringify(input)}-${source.id}`,
        "projects.create",
        input,
        host,
      );

    await expect(create({ name: "../x" })).rejects.toThrow(/folder name/);
    await expect(create({ name: "a b" })).rejects.toThrow(/folder name/);
    await expect(create({ name: ".hidden" })).rejects.toThrow(/folder name/);
    await expect(
      create({ name: "ok", parent: "relative/dir" }),
    ).rejects.toThrow(/parent/);
    await expect(
      create({ name: "ok", parent: "/Users/sam/../etc" }),
    ).rejects.toThrow(/\.\./);
    await expect(
      create({ name: "ok", parent: "~/projects\\..\\..\\etc" }),
    ).rejects.toThrow(/\.\./);
    await expect(
      create({ name: "ok" }, newSession("claude", APP)),
    ).rejects.toThrow(/Mono's own chat/);

    const habitSession = newSession("claude", HOME);
    saveMonoSessionId(id, habitSession.id);
    habitRunIds.add(habitSession.id);
    await expect(create({ name: "ok" }, habitSession)).rejects.toThrow(
      /Mono's own chat/,
    );
    expect(createFolder).not.toHaveBeenCalled();

    const withoutHook = { ...host, createFolder: undefined } as AgentAppHost;
    await expect(
      handleAgentApp(
        chatOf(id),
        "c-no-hook",
        "projects.create",
        { name: "ok" },
        withoutHook,
      ),
    ).rejects.toThrow(/createFolder|unavailable/i);
  });
});

describe("projects.look and projects.look.set", () => {
  it("reads and updates a Mono's project look in tabGroups storage, and resets with null", async () => {
    const id = ensureStarterMono(KICKOFF_MONO)!;
    addMonoProject(id, APP);
    const chat = chatOf(id);
    const { host } = monoHost();
    const mascot = PROJECT_MASCOTS[3]!.name;

    const initial = (await handleAgentApp(
      chat,
      "look-1",
      "projects.look",
      {},
      host,
    )) as {
      project: string;
      name: string;
      label: string | null;
      choices: { mascots: string[]; colors: unknown[] };
    };
    expect(initial.project).toBe(APP);
    expect(initial.name).toBe("app");
    expect(initial.label).toBeNull();
    expect(initial.choices.mascots).toContain(mascot);
    expect(initial.choices.colors).toHaveLength(TAB_GROUP_COLORS.length);

    const updated = (await handleAgentApp(
      chat,
      "look-2",
      "projects.look.set",
      { project: APP, label: "My App", color: "#AA3366", mascot },
      host,
    )) as {
      label: string | null;
      color: { value: string; palette: number | null; custom: string | null };
      mascot: { name: string; saved: string | null };
    };
    expect(updated.label).toBe("My App");
    expect(updated.color).toEqual({
      value: "#aa3366",
      palette: null,
      custom: "#aa3366",
    });
    expect(updated.mascot).toEqual({ name: mascot, saved: mascot });
    expect(loadTabGroupLabels()[APP]).toBe("My App");
    expect(loadTabGroupCustomColors()[APP]).toBe("#aa3366");
    expect(loadTabGroupMascots()[APP]).toBe(mascot);

    const paletteUpdated = (await handleAgentApp(
      chat,
      "look-3",
      "projects.look.set",
      { color: 2 },
      host,
    )) as {
      color: { value: string; palette: number | null; custom: string | null };
    };
    expect(paletteUpdated.color).toEqual({
      value: TAB_GROUP_COLORS[2],
      palette: 2,
      custom: null,
    });
    expect(loadTabGroupColors()[APP]).toBe(2);
    expect(loadTabGroupCustomColors()[APP]).toBeUndefined();

    const cleared = (await handleAgentApp(
      chat,
      "look-4",
      "projects.look.set",
      { label: null, color: null, mascot: null },
      host,
    )) as {
      label: string | null;
      color: { palette: number | null; custom: string | null };
      mascot: { saved: string | null };
    };
    expect(cleared.label).toBeNull();
    expect(cleared.color.palette).toBeNull();
    expect(cleared.color.custom).toBeNull();
    expect(cleared.mascot.saved).toBeNull();
  });

  it("allows a normal session on its own project and refuses unlisted or foreign projects", async () => {
    const id = ensureStarterMono(KICKOFF_MONO)!;
    addMonoProject(id, APP);
    const chat = chatOf(id);
    const { host } = monoHost();

    // Mono cannot touch a project not on its list.
    await expect(
      handleAgentApp(
        chat,
        "look-refuse-mono",
        "projects.look.set",
        { project: SITE, label: "Site" },
        host,
      ),
    ).rejects.toThrow(/Not one of your projects/);

    // Normal session can style its own project, not another project.
    const session = newSession("claude", SITE);
    const own = (await handleAgentApp(
      session,
      "look-own",
      "projects.look.set",
      { label: "Docs Site" },
      host,
    )) as { project: string; label: string | null };
    expect(own.project).toBe(SITE);
    expect(own.label).toBe("Docs Site");

    await expect(
      handleAgentApp(
        session,
        "look-foreign",
        "projects.look.set",
        { project: APP, label: "Hijack" },
        host,
      ),
    ).rejects.toThrow(/own project/);

    await expect(
      handleAgentApp(chat, "look-empty", "projects.look.set", {}, host),
    ).rejects.toThrow(/at least one/);
  });
});

describe("monos.all and monos.make", () => {
  it("refuses normal sessions, other Monos, and Maker habit runs", async () => {
    const kickoff = ensureStarterMono(KICKOFF_MONO)!;
    const maker = ensureStarterMono(MONO_MAKER)!;
    const { host, habitRunIds } = monoHost();

    await expect(
      handleAgentApp(chatOf(kickoff), "a1", "monos.all", {}, host),
    ).rejects.toThrow(/Mono Builder/);
    await expect(
      handleAgentApp(
        chatOf(kickoff),
        "a2",
        "monos.make",
        { name: "X" },
        host,
      ),
    ).rejects.toThrow(/Mono Builder/);
    await expect(
      handleAgentApp(newSession("claude", APP), "b1", "monos.all", {}, host),
    ).rejects.toThrow(/Mono Builder/);
    await expect(
      handleAgentApp(
        newSession("claude", APP),
        "b2",
        "monos.make",
        { name: "X" },
        host,
      ),
    ).rejects.toThrow(/Mono Builder/);

    const habitChat = chatOf(maker);
    habitRunIds.add(habitChat.id);
    await expect(
      handleAgentApp(habitChat, "h1", "monos.all", {}, host),
    ).rejects.toThrow(/Mono Builder/);
  });

  it("lists Monos with choices, creates a Mono with soul and paused habit, and guards updates with expectedSoulHash", async () => {
    rememberProject(SITE);
    rememberProject(APP);
    const maker = ensureStarterMono(MONO_MAKER)!;
    const chat = chatOf(maker);
    const { host, habits, writeAgentFile } = monoHost();
    const chosenMascot = PROJECT_MASCOTS[5]!.name;

    const all = (await handleAgentApp(chat, "l", "monos.all", {}, host)) as {
      monos: { name: string }[];
      choices: {
        mascots: string[];
        projects: { path: string }[];
        colors: unknown[];
      };
    };
    expect(all.monos.map((mono) => mono.name)).toEqual(["Mono Builder"]);
    expect(all.choices.mascots).toContain(chosenMascot);
    expect(all.choices.projects.map((project) => project.path)).toEqual([
      APP,
      SITE,
    ]);
    expect(all.choices.colors).toHaveLength(MONO_COLORS.length);

    const made = (await handleAgentApp(
      chat,
      "m",
      "monos.make",
      {
        name: "Releases",
        mascot: chosenMascot,
        color: 3,
        projects: ["app", SITE],
        instructions: "You are Releases.",
        habit: {
          name: "Weekly notes",
          instructions: "Draft release notes.",
          schedule: { kind: "weekly", dayOfWeek: 5, time: "16:00" },
        },
      },
      host,
    )) as {
      mono: {
        id: string;
        instructions: string;
        soulHash: string;
        habits: { enabled: boolean }[];
      };
      created: boolean;
    };
    expect(made.created).toBe(true);
    expect(findMono(made.mono.id)).toMatchObject({
      name: "Releases",
      mascot: chosenMascot,
      color: MONO_COLORS[3],
      projects: [APP, SITE],
    });
    expect(made.mono.instructions).toBe("You are Releases.");
    expect(habits.get(made.mono.id)).toHaveLength(1);
    expect(made.mono.habits[0]?.enabled).toBe(false);

    // Changing existing SOUL.md requires expectedSoulHash.
    await expect(
      handleAgentApp(
        chat,
        "u1",
        "monos.make",
        { id: made.mono.id, instructions: "New." },
        host,
      ),
    ).rejects.toThrow(/expectedSoulHash/);

    const detail = (await handleAgentApp(
      chat,
      "d",
      "monos.all",
      { id: made.mono.id },
      host,
    )) as { soulHash: string; instructions: string };
    expect(detail.instructions).toBe("You are Releases.");

    await handleAgentApp(
      chat,
      "u2",
      "monos.make",
      {
        id: made.mono.id,
        color: "#AA3366",
        instructions: "New.",
        expectedSoulHash: detail.soulHash,
      },
      host,
    );
    expect(findMono(made.mono.id)).toMatchObject({
      name: "Releases",
      color: "#aa3366",
      projects: [APP, SITE],
    });

    // A stale hash changes nothing, not even the look.
    await expect(
      handleAgentApp(
        chat,
        "u3",
        "monos.make",
        {
          id: made.mono.id,
          color: 1,
          instructions: "Newer.",
          expectedSoulHash: "stale",
        },
        host,
      ),
    ).rejects.toThrow(/expectedSoulHash/);
    expect(findMono(made.mono.id)?.color).toBe("#aa3366");

    // A later step failing puts the old look back.
    const latest = (await handleAgentApp(
      chat,
      "d2",
      "monos.all",
      { id: made.mono.id },
      host,
    )) as { soulHash: string };
    writeAgentFile.mockRejectedValueOnce(new Error("disk full"));
    await expect(
      handleAgentApp(
        chat,
        "u4",
        "monos.make",
        {
          id: made.mono.id,
          name: "Ship",
          projects: [],
          instructions: "Broken write",
          expectedSoulHash: latest.soulHash,
        },
        host,
      ),
    ).rejects.toThrow(/disk full/);
    expect(findMono(made.mono.id)).toMatchObject({
      name: "Releases",
      projects: [APP, SITE],
    });
  });

  const daily = { name: "Daily", instructions: "Review", schedule: { kind: "daily" } };

  it.each([false, true])("keeps a concurrent project removal when habit setup fails (projects supplied: %s)", async (explicit) => {
    rememberProject(APP);
    rememberProject(SITE);
    const chat = chatOf(ensureStarterMono(MONO_MAKER)!);
    const { host } = monoHost();
    const { mono } = await handleAgentApp(chat, "create", "monos.make", {
      name: "Reader", projects: [APP],
    }, host) as { mono: { id: string } };
    vi.mocked(host.habits!.update).mockImplementationOnce(async () => {
      removeMonoProject(mono.id, APP);
      throw new Error("disk full");
    });
    await expect(handleAgentApp(chat, "edit", "monos.make", {
      id: mono.id, habit: daily, ...(explicit ? { projects: [APP, SITE] } : {}),
    }, host)).rejects.toThrow("disk full");
    expect(findMono(mono.id)?.projects).toEqual([]);
  });

  it("restores standing instructions when the habit save fails", async () => {
    const chat = chatOf(ensureStarterMono(MONO_MAKER)!);
    const { host, souls, writeAgentFile } = monoHost();
    const { mono } = await handleAgentApp(chat, "create", "monos.make", {
      name: "Reader", instructions: "Original",
    }, host) as { mono: { id: string; soulHash: string } };
    vi.mocked(host.habits!.update).mockRejectedValueOnce(new Error("disk full"));
    await expect(handleAgentApp(chat, "edit", "monos.make", {
      id: mono.id, name: "Renamed", instructions: "Changed",
      expectedSoulHash: mono.soulHash, habit: daily,
    }, host)).rejects.toThrow("disk full");
    expect(findMono(mono.id)?.name).toBe("Reader");
    expect(souls.get(mono.id)?.text).toBe("Original");
    expect(writeAgentFile).toHaveBeenLastCalledWith(mono.id, "SOUL.md", "Original", "soul@2");
  });

  it("keeps a concurrent instruction edit when rollback conflicts", async () => {
    const chat = chatOf(ensureStarterMono(MONO_MAKER)!);
    const { host, souls } = monoHost();
    const { mono } = await handleAgentApp(chat, "create", "monos.make", {
      name: "Reader",
    }, host) as { mono: { id: string; soulHash: string } };
    vi.mocked(host.habits!.update).mockImplementationOnce(async () => {
      souls.set(mono.id, { text: "Concurrent edit", version: 3 });
      throw new Error("disk full");
    });
    await expect(handleAgentApp(chat, "edit", "monos.make", {
      id: mono.id, instructions: "Changed", expectedSoulHash: mono.soulHash, habit: daily,
    }, host)).rejects.toThrow(/could not be undone/);
    expect(souls.get(mono.id)?.text).toBe("Concurrent edit");
  });

  it.each(["Daily", "New"])("undoes a saved habit (%s) if the final read fails", async (name) => {
    const chat = chatOf(ensureStarterMono(MONO_MAKER)!);
    const { host, habits } = monoHost();
    const { mono } = await handleAgentApp(chat, "create", "monos.make", {
      name: "Reader", habit: daily,
    }, host) as { mono: { id: string } };
    const before = habits.get(mono.id);
    vi.mocked(host.habits!.load)
      .mockResolvedValueOnce(before!)
      .mockRejectedValueOnce(new Error("read failed"));
    await expect(handleAgentApp(chat, "edit", "monos.make", {
      id: mono.id, habit: { ...daily, name, instructions: "Changed" },
    }, host)).rejects.toThrow("read failed");
    expect(habits.get(mono.id)).toEqual(before);
  });

  it("rolls back a newly created Mono when file initialization fails", async () => {
    const maker = ensureStarterMono(MONO_MAKER)!;
    const chat = chatOf(maker);
    const { host, agentFiles } = monoHost();
    agentFiles.mockRejectedValueOnce(new Error("offline"));

    await expect(
      handleAgentApp(chat, "f", "monos.make", { name: "Flaky" }, host),
    ).rejects.toThrow(/offline/);
    expect(listMonos().map((mono) => mono.name)).toEqual(["Mono Builder"]);

    const retry = (await handleAgentApp(
      chat,
      "f2",
      "monos.make",
      { name: "Flaky" },
      host,
    )) as { created: boolean };
    expect(retry.created).toBe(true);
  });

  it("validates the whole request before creating anything and never alters itself", async () => {
    rememberProject(APP);
    const maker = ensureStarterMono(MONO_MAKER)!;
    const chat = chatOf(maker);
    const { host } = monoHost();
    const make = (input: Record<string, unknown>, source = chat) =>
      handleAgentApp(
        source,
        `m-${JSON.stringify(input)}-${source.runtimeMode}`,
        "monos.make",
        input,
        host,
      );

    await expect(make({ mascot: PROJECT_MASCOTS[0]!.name })).rejects.toThrow(
      /needs a name/,
    );
    await expect(make({ name: "Mono Builder" })).rejects.toThrow(
      /already has that name/,
    );
    await expect(make({ name: "X", mascot: "dragon" })).rejects.toThrow(
      /mascot/,
    );
    await expect(make({ name: "X", color: "red" })).rejects.toThrow(/color/);
    await expect(make({ name: "X", projects: ["nowhere"] })).rejects.toThrow(
      /not one project/,
    );
    await expect(make({ name: "X", habit: { name: "h" } })).rejects.toThrow(
      /habit requires/,
    );
    await expect(make({ id: maker, name: "Y" })).rejects.toThrow(/soul.update/);
    await expect(
      make({ name: "X", instructions: "Hi" }, chatOf(maker, "auto")),
    ).rejects.toThrow(/Full access/);

    expect(listMonos()).toHaveLength(1);
  });
});

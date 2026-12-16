import {
  addMonoProject,
  createMono,
  findMono,
  listMonos,
  MONO_COLORS,
  monoLook,
  monoWorksOn,
  removeMono,
  updateMono,
  type Mono,
} from "../../monos/model/mono";
import { MonoFileConflict } from "../../monos/model/monoFiles";
import {
  HABITS_MAX,
  habitSchedule,
  newHabit,
  nextHabitRunAt,
  parseHabits,
  serializeHabits,
  type Habit,
} from "../../monos/model/monoHabits";
import { MONO_MAKER } from "../../monos/starters/makerMono";
import { DEFAULT_PROJECTS_PARENT } from "../../monos/starters/projectFolders";
import {
  starterMonoId,
  withMonoConfigurationLock,
} from "../../monos/starters/starterMono";
import {
  PROJECT_MASCOTS,
  projectMascot,
} from "../../projects/model/projectMascots";
import {
  isLocalProject,
  loadPinnedProjects,
  loadRecents,
  looksLikeProject,
  normalizeProjectPath,
  notifyProjectPathsChanged,
  rememberProject,
  sameProjectPath,
} from "../../projects/model/recents";
import type { Session } from "../../sessions/model/session";
import {
  pathKey,
  projectKey,
  projectName,
  resolveWorkspacePath,
} from "../../../shared/lib/paths";
import {
  loadTabGroupColors,
  loadTabGroupCustomColors,
  loadTabGroupLabels,
  loadTabGroupLogos,
  loadTabGroupMascots,
  resolveTabGroupColor,
  resolveTabGroupColorIndex,
  resolveTabGroupCustomColor,
  saveTabGroupColor,
  saveTabGroupCustomColor,
  saveTabGroupLabel,
  saveTabGroupMascot,
  TAB_GROUP_COLORS,
} from "../../workspace/model/tabGroups";
import { habitView, type AgentAppHost } from "./agentApp";

export type ProjectLook = {
  project: string;
  name: string;
  label: string | null;
  color: { value: string; palette: number | null; custom: string | null };
  mascot: { name: string; saved: string | null };
  logo: string | null;
  choices: { colors: { index: number; value: string }[]; mascots: string[] };
};

const STARTER_ACTIONS = new Set([
  "monos.all",
  "monos.make",
  "projects.look",
  "projects.look.set",
  "projects.create",
]);

const HEX = /^#[0-9a-fA-F]{6}$/;
const FOLDER_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const LABEL_MAX = 40;
const PROJECTS_MAX = 50;
const SOUL_CHANGED =
  'Its SOUL.md exists or changed; read it with monos.all {"id"} and pass soulHash as expectedSoulHash';

export function isStarterAppAction(action: string): boolean {
  return STARTER_ACTIONS.has(action);
}

function text(value: unknown, name: string, max: number): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(
      `${name} must be non-empty text (at most ${max} characters)`,
    );
  }
  return value.trim();
}

export async function handleAgentAppStarters(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  switch (action) {
    case "projects.create":
      return handleProjectCreate(source, input, host);
    case "projects.look":
      return projectLook(resolveLookProject(source, action, input, host));
    case "projects.look.set":
      return setProjectLook(
        resolveLookProject(source, action, input, host),
        input,
      );
    case "monos.all":
    case "monos.make":
      return handleMonoMaker(source, action, input, host);
  }
  throw new Error(`Unknown app action: ${action}`);
}

function parentFolder(value: unknown): string {
  if (value === undefined) return DEFAULT_PROJECTS_PARENT;
  if (
    typeof value !== "string" ||
    value.length > 1024 ||
    !(value.startsWith("/") || value.startsWith("~/"))
  ) {
    throw new Error("parent must be an absolute or ~/ folder path");
  }
  if (
    value.split(/[\\/]/).some((segment) => segment === "." || segment === "..")
  ) {
    throw new Error("parent cannot contain . or .. segments");
  }
  if (value.includes("\\")) {
    throw new Error("parent must use forward slashes");
  }
  return value.replace(/\/+$/, "") || "/";
}

async function handleProjectCreate(
  source: Session,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<{ project: string; name: string; note: string }> {
  const mono = host.monoOf?.(source.id);
  if (!mono || !host.isMono(source.id) || host.isHabitRun?.(source.id)) {
    throw new Error("Only a Mono's own chat can create a project");
  }
  const name = input.name;
  if (typeof name !== "string" || !FOLDER_NAME.test(name)) {
    throw new Error(
      "name must be a folder name: letters, digits, '.', '_' or '-', starting with a letter or digit, up to 64 characters",
    );
  }
  const parent = parentFolder(input.parent);
  const createFolder = host.createFolder;
  if (!createFolder) {
    throw new Error(
      "Project creation is unavailable: createFolder host hook is missing",
    );
  }
  const rawPath = parent === "/" ? `/${name}` : `${parent}/${name}`;
  const expanded = rawPath.startsWith("~/")
    ? (resolveWorkspacePath(rawPath, source.cwd) ?? rawPath)
    : rawPath;
  const project = normalizeProjectPath(expanded);

  return withMonoConfigurationLock(async () => {
    if (!findMono(mono.id)) {
      throw new Error("Your Mono is no longer on the roster");
    }
    await createFolder(project);
    if (host.addProject) {
      host.addProject(project);
    }
    if (!loadRecents().some((entry) => sameProjectPath(entry.path, project))) {
      rememberProject(project);
    }
    notifyProjectPathsChanged();
    const current = findMono(mono.id);
    if (current && !monoWorksOn(current, project)) {
      addMonoProject(mono.id, project);
    }
    return {
      project,
      name: projectName(project),
      note: "Created empty and added to MonoCode and to your projects. Write files with absolute paths; pass this path as project to other actions.",
    };
  });
}

function resolveLookProject(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): string {
  const named =
    input.project === undefined
      ? undefined
      : text(input.project, "project", 4096);
  const mono = host.monoOf?.(source.id);
  if (!mono) {
    if (host.isMono(source.id) || host.isHabitRun?.(source.id)) {
      throw new Error("Not one of your projects");
    }
    if (!looksLikeProject(source.cwd)) {
      throw new Error("Choose a project folder in this session first");
    }
    if (!named) return source.cwd;
    if (
      pathKey(named) === pathKey(source.cwd) ||
      projectName(source.cwd) === named
    ) {
      return source.cwd;
    }
    throw new Error(`${action} only works in this session's own project`);
  }
  const choices = () =>
    mono.projects.length
      ? mono.projects
          .map((path) => `${projectName(path)} (${path})`)
          .join(", ")
      : "none yet; the user adds them from your details panel";
  if (named) {
    const byPath = mono.projects.find(
      (path) => pathKey(path) === pathKey(named),
    );
    const byName = mono.projects.filter((path) => projectName(path) === named);
    const match = byPath ?? (byName.length === 1 ? byName[0] : undefined);
    if (!match) {
      throw new Error(`Not one of your projects. Yours: ${choices()}`);
    }
    return match;
  }
  const own = mono.projects.find(
    (path) => pathKey(path) === pathKey(source.cwd),
  );
  if (own) return own;
  if (mono.projects.length === 1) return mono.projects[0]!;
  throw new Error(`Pass "project" to choose one. Yours: ${choices()}`);
}

export function projectLook(cwd: string): ProjectLook {
  const key = projectKey(cwd);
  const name = projectName(cwd);
  const colors = loadTabGroupColors();
  const custom = loadTabGroupCustomColors();
  const saved = loadTabGroupMascots()[key] ?? null;
  return {
    project: cwd,
    name,
    label: loadTabGroupLabels()[key]?.trim() || null,
    color: {
      value: resolveTabGroupColor(key, colors, custom, name),
      palette: resolveTabGroupColorIndex(key, colors, custom),
      custom: resolveTabGroupCustomColor(key, custom),
    },
    mascot: { name: projectMascot(name, saved).name, saved },
    logo: loadTabGroupLogos()[key] ?? null,
    choices: {
      colors: TAB_GROUP_COLORS.map((value, index) => ({ index, value })),
      mascots: PROJECT_MASCOTS.map((mascot) => mascot.name),
    },
  };
}

type LookChange = {
  label?: string | null;
  color?: string | number | null;
  mascot?: string | null;
};

function lookChange(input: Record<string, unknown>): LookChange {
  const change: LookChange = {};
  if (input.label !== undefined) {
    if (
      input.label !== null &&
      (typeof input.label !== "string" || input.label.trim().length > LABEL_MAX)
    ) {
      throw new Error(
        `label must be text up to ${LABEL_MAX} characters, or null for the folder name`,
      );
    }
    change.label = input.label === null ? null : input.label.trim();
  }
  if (input.color !== undefined) {
    const color = input.color;
    const isIndex =
      typeof color === "number" &&
      Number.isInteger(color) &&
      color >= 0 &&
      color < TAB_GROUP_COLORS.length;
    if (
      color !== null &&
      !isIndex &&
      !(typeof color === "string" && HEX.test(color))
    ) {
      throw new Error(
        `color must be a palette index 0-${TAB_GROUP_COLORS.length - 1}, a #rrggbb hex, or null for the default`,
      );
    }
    change.color = color as string | number | null;
  }
  if (input.mascot !== undefined) {
    const mascot = input.mascot;
    if (
      mascot !== null &&
      !(
        typeof mascot === "string" &&
        PROJECT_MASCOTS.some((entry) => entry.name === mascot)
      )
    ) {
      throw new Error(
        "mascot must be one of choices.mascots from projects.look, or null for the default",
      );
    }
    change.mascot = mascot as string | null;
  }
  if (!Object.keys(change).length) {
    throw new Error("Pass at least one of label, color or mascot");
  }
  return change;
}

export function setProjectLook(
  cwd: string,
  input: Record<string, unknown>,
): ProjectLook {
  const change = lookChange(input);
  const key = projectKey(cwd);
  if (change.label !== undefined) saveTabGroupLabel(key, change.label ?? "");
  if (change.color !== undefined) {
    if (typeof change.color === "string") {
      saveTabGroupCustomColor(key, change.color);
    } else {
      saveTabGroupColor(key, change.color);
    }
  }
  if (change.mascot !== undefined) saveTabGroupMascot(key, change.mascot);
  return projectLook(cwd);
}

function railProjects(): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const path of [
    ...loadRecents().map((project) => project.path),
    ...loadPinnedProjects(),
  ]) {
    if (!isLocalProject(path)) continue;
    const key = pathKey(path);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(path);
  }
  return out;
}

function summary(mono: Mono) {
  const look = monoLook(mono);
  return {
    id: mono.id,
    name: look.name,
    mascot: look.mascot,
    color: look.color,
    projects: look.projects,
  };
}

function makerChoices() {
  return {
    mascots: PROJECT_MASCOTS.map((mascot) => mascot.name),
    colors: MONO_COLORS.map((value, index) => ({ index, value })),
    projects: railProjects().map((path) => ({ path, name: projectName(path) })),
  };
}

function resolveProjects(value: unknown): string[] {
  if (!Array.isArray(value) || value.length > PROJECTS_MAX) {
    throw new Error(
      `projects must be a list of up to ${PROJECTS_MAX} project paths or names`,
    );
  }
  const rail = railProjects();
  return value.map((entry) => {
    const named = text(entry, "Each project", 4096);
    const byPath = rail.find((path) => pathKey(path) === pathKey(named));
    const byName = rail.filter((path) => projectName(path) === named);
    const match = byPath ?? (byName.length === 1 ? byName[0] : undefined);
    if (!match) {
      throw new Error(
        `${named} is not one project on the rail; see choices.projects in monos.all`,
      );
    }
    return match;
  });
}

function colorInput(value: unknown): string {
  if (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value >= 0 &&
    value < MONO_COLORS.length
  ) {
    return MONO_COLORS[value]!;
  }
  if (typeof value === "string" && HEX.test(value)) return value.toLowerCase();
  throw new Error(
    `color must be a palette index 0-${MONO_COLORS.length - 1} or a #rrggbb hex`,
  );
}

function mascotInput(value: unknown): string {
  if (
    typeof value === "string" &&
    PROJECT_MASCOTS.some((mascot) => mascot.name === value)
  ) {
    return value;
  }
  throw new Error("mascot must be one of choices.mascots from monos.all");
}

function habitInput(value: unknown) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("habit must be an object");
  }
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).filter(
    (key) =>
      !["id", "name", "instructions", "schedule", "enabled"].includes(key),
  );
  if (unknown.length) {
    throw new Error(`Unknown habit fields: ${unknown.join(", ")}`);
  }
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new Error("habit.enabled must be true or false");
  }
  return {
    ...(input.id === undefined ? {} : { id: text(input.id, "habit.id", 128) }),
    ...(input.name === undefined
      ? {}
      : { name: text(input.name, "habit.name", 80) }),
    ...(input.instructions === undefined
      ? {}
      : { instructions: text(input.instructions, "habit.instructions", 4000) }),
    ...(input.schedule === undefined
      ? {}
      : { schedule: habitSchedule(input.schedule) }),
    ...(input.enabled === undefined
      ? {}
      : { enabled: input.enabled as boolean }),
  };
}

function configuredHabit(
  list: Habit[],
  input: NonNullable<ReturnType<typeof habitInput>>,
  now: number,
): Habit {
  const matches = input.id
    ? list.filter((entry) => entry.id === input.id)
    : list.filter((entry) => entry.name === input.name);
  if (matches.length > 1) {
    throw new Error(
      "More than one habit has that name; pass habit.id from monos.all",
    );
  }
  const current = matches[0];
  if (input.id && !current) {
    throw new Error("No habit with that id; use monos.all");
  }
  if (!current && (!input.name || !input.instructions || !input.schedule)) {
    throw new Error("A new habit requires name, instructions and schedule");
  }
  if (!current && list.length >= HABITS_MAX) {
    throw new Error(`A Mono can have at most ${HABITS_MAX} habits`);
  }
  const next: Habit = current
    ? { ...current, ...input }
    : {
        ...newHabit(
          {
            name: input.name!,
            instructions: input.instructions!,
            schedule: input.schedule!,
          },
          now,
        ),
        enabled: input.enabled ?? false,
      };
  if (current && (input.schedule || (next.enabled && !current.enabled))) {
    next.nextRunAt = nextHabitRunAt(next.schedule, now);
  }
  return next;
}

async function handleMonoMaker(
  source: Session,
  action: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const makerId = starterMonoId(MONO_MAKER);
  if (
    !makerId ||
    !host.isMono(source.id) ||
    host.isHabitRun?.(source.id) ||
    host.monoOf?.(source.id)?.id !== makerId
  ) {
    throw new Error(`${action} is only for the Mono Maker's own chat`);
  }
  if (!host.habits) {
    throw new Error("Mono configuration is unavailable in this window");
  }
  if (action === "monos.all") return monosAll(input, host);
  return withMonoConfigurationLock(() =>
    monosMake(source, makerId, input, host),
  );
}

async function detail(id: string, host: AgentAppHost) {
  const [files, habits] = await Promise.all([
    host.agentFiles(id),
    host.habits!.load(id),
  ]);
  const mono = findMono(id);
  if (!mono) throw new Error("That Mono was removed");
  return {
    ...summary(mono),
    instructions: files.soul,
    soulHash: files.soulHash,
    habits: habits.map(habitView),
  };
}

async function monosAll(
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  if (input.id !== undefined) {
    const id = text(input.id, "id", 128);
    if (!findMono(id)) throw new Error("No Mono with that id; use monos.all");
    return detail(id, host);
  }
  const monos = await Promise.all(
    listMonos().map(async (mono) => ({
      ...summary(mono),
      habits: (await host.habits!.load(mono.id)).length,
    })),
  );
  return { monos, choices: makerChoices() };
}

async function monosMake(
  source: Session,
  makerId: string,
  input: Record<string, unknown>,
  host: AgentAppHost,
): Promise<unknown> {
  const id = input.id === undefined ? undefined : text(input.id, "id", 128);
  if (id === makerId) {
    throw new Error("Change your own instructions with soul.update");
  }
  const existing = id ? findMono(id) : undefined;
  if (id && !existing) throw new Error("No Mono with that id; use monos.all");

  const name =
    input.name === undefined ? undefined : text(input.name, "name", 40);
  if (!existing && !name) throw new Error("A new Mono needs a name");
  if (
    name &&
    listMonos().some(
      (mono) => mono.id !== existing?.id && monoLook(mono).name === name,
    )
  ) {
    throw new Error(
      "A Mono already has that name; pass its id to change it, or pick another name",
    );
  }

  const mascot =
    input.mascot === undefined ? undefined : mascotInput(input.mascot);
  const color = input.color === undefined ? undefined : colorInput(input.color);
  const projects =
    input.projects === undefined ? undefined : resolveProjects(input.projects);
  const instructions =
    input.instructions === undefined
      ? undefined
      : text(input.instructions, "instructions", 12_000);
  if (instructions !== undefined && source.runtimeMode !== "full-access") {
    throw new Error(
      "Standing instructions need Full access; change this chat's permissions in MonoCode",
    );
  }
  const expectedSoulHash =
    input.expectedSoulHash === undefined
      ? undefined
      : text(input.expectedSoulHash, "expectedSoulHash", 256);
  const habit = habitInput(input.habit);
  const now = (host.now?.() ?? new Date()).getTime();
  if (habit) {
    configuredHabit(
      existing ? await host.habits!.load(existing.id) : [],
      habit,
      now,
    );
  }

  // An existing Mono's SOUL.md is checked through host.agentFiles before anything changes.
  const filesBefore =
    existing && instructions !== undefined
      ? await host.agentFiles(existing.id)
      : undefined;
  if (
    filesBefore &&
    filesBefore.soul.trim() !== instructions &&
    expectedSoulHash !== filesBefore.soulHash
  ) {
    throw new Error(SOUL_CHANGED);
  }

  const monoId = existing?.id ?? createMono(projects ?? []).id;
  const undo: (() => Promise<unknown>)[] = [];
  const configure = () =>
    updateMono(monoId, (current) => {
      if (existing && projects && JSON.stringify(current.projects) !== JSON.stringify(existing.projects)) {
        throw new Error("Project access changed during setup. Check the Mono's projects and try again.");
      }
      return {
        ...current,
        ...(name ? { name } : {}),
        ...(mascot ? { mascot } : {}),
        ...(color ? { color } : {}),
        ...(projects ? { projects } : {}),
      };
    });
  try {
    if (!existing) configure();
    const files = filesBefore ?? (await host.agentFiles(monoId));
    if (!findMono(monoId)) throw new Error("That Mono was removed");
    if (instructions !== undefined && files.soul.trim() !== instructions) {
      const hashToReplace = existing ? expectedSoulHash! : files.soulHash;
      try {
        const writtenHash = await host.writeAgentFile(
          monoId,
          "SOUL.md",
          instructions,
          hashToReplace,
        );
        undo.push(() => host.writeAgentFile(monoId, "SOUL.md", files.soul, writtenHash));
      } catch (error) {
        if (error instanceof MonoFileConflict) throw new Error(SOUL_CHANGED);
        throw error;
      }
    }
    if (habit) {
      const { previous, next } = await host.habits!.update(monoId, (list) => {
        const next = configuredHabit(list, habit, now);
        const previous = list.find((entry) => entry.id === next.id);
        return {
          habits: previous
            ? list.map((entry) => (entry.id === next.id ? next : entry))
            : [...list, next],
          result: { previous, next },
        };
      });
      undo.push(() => host.habits!.update(monoId, (list) => {
        // Compare the persisted form (including schedule defaults). Leave
        // other habits and any intervening edit to this one alone.
        const current = list.find((entry) => entry.id === next.id);
        const stored = (entry: Habit) => serializeHabits(parseHabits(serializeHabits([entry])));
        if (current && stored(current) !== stored(next)) throw new MonoFileConflict();
        return {
          habits: list.flatMap((entry) =>
            entry.id !== next.id ? [entry] : previous ? [previous] : [],
          ),
          result: undefined,
        };
      }));
    }
    // Publish existing roster changes last, so a failed write never rolls
    // back access the user revoked while setup was waiting.
    const mono = await detail(monoId, host);
    if (existing) {
      const updated = configure();
      if (!updated) throw new Error("That Mono was removed");
      Object.assign(mono, summary(updated));
    }
    return {
      mono,
      created: !existing,
      note: "Made without starting a turn. It is on the Monos rail; habits stay paused unless enabled:true.",
    };
  } catch (error) {
    const restored = await Promise.allSettled(undo.map((restore) => restore()));
    if (!existing) {
      removeMono(monoId);
    }
    if (restored.some((result) => result.status === "rejected")) {
      throw new Error("Mono setup failed and some changes could not be undone. Check its instructions and habits.");
    }
    throw error;
  }
}

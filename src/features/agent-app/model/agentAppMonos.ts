import type { AgentAppHost } from "./agentApp";
import { CLIENT_HARNESSES } from "../../orchestration/model/modelRoles";
import { isLocalProject, sameProjectPath } from "../../projects/model/recents";
import {
  cleanMonoAsks,
  createMono,
  findMono,
  listMonos,
  MONO_ASK_LENGTH,
  MONO_ASKS_MAX,
  MONO_JOB_MAX,
  monoLook,
  updateMono,
  type Mono,
} from "../../monos/model/mono";
import { withMonoConfigurationLock } from "../../monos/starters/starterMono";
import { isStarterMono } from "../../monos/starters/allStarterMonos";
import {
  HABITS_MAX,
  habitSchedule,
  habitScheduleLabel,
  newHabit,
  nextHabitRunAt,
  type Habit,
} from "../../monos/model/monoHabits";
import {
  RUNTIME_MODES,
  type HarnessId,
  type RuntimeMode,
  type Session,
} from "../../sessions/model/session";

export function configurationText(
  value: unknown,
  name: string,
  max: number,
): string {
  if (typeof value !== "string" || !value.trim() || value.length > max) {
    throw new Error(
      `${name} must be non-empty text (at most ${max} characters)`,
    );
  }
  return value.trim();
}

/** The line under a Mono's name and the bubbles above its input. */
export function monoIntroInput(input: Record<string, unknown>): {
  job?: string;
  asks?: string[];
} {
  const { job, asks } = input;
  if (
    asks !== undefined &&
    (!Array.isArray(asks) || asks.length > MONO_ASKS_MAX)
  ) {
    throw new Error(`asks must be a list of up to ${MONO_ASKS_MAX} suggestions`);
  }
  return {
    ...(job === undefined
      ? {}
      : { job: configurationText(job, "job", MONO_JOB_MAX) }),
    ...(asks === undefined
      ? {}
      : {
          asks: cleanMonoAsks(
            asks.map((ask) => configurationText(ask, "Each ask", MONO_ASK_LENGTH)),
          ),
        }),
  };
}

function exclusiveProject(mono: Mono, cwd: string): boolean {
  // Starters stay shared even after they make their first project.
  return (
    mono.projects.length === 1 &&
    sameProjectPath(mono.projects[0], cwd) &&
    !isStarterMono(mono.id)
  );
}

function scopedMono(id: string, cwd: string): Mono {
  const mono = findMono(id);
  if (!mono || !exclusiveProject(mono, cwd)) {
    throw new Error(
      "That Mono is not exclusive to this project; use monos.list for available Monos",
    );
  }
  return mono;
}

export function habitInput(value: unknown) {
  if (value === undefined) return undefined;
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("habit must be an object");
  }
  const input = value as Record<string, unknown>;
  const unknown = Object.keys(input).filter(
    (key) =>
      !["id", "name", "instructions", "schedule", "enabled"].includes(key),
  );
  if (unknown.length)
    throw new Error(`Unknown habit fields: ${unknown.join(", ")}`);
  if (input.enabled !== undefined && typeof input.enabled !== "boolean") {
    throw new Error("habit.enabled must be true or false");
  }
  return {
    ...(input.id === undefined
      ? {}
      : { id: configurationText(input.id, "habit.id", 128) }),
    ...(input.name === undefined
      ? {}
      : { name: configurationText(input.name, "habit.name", 80) }),
    ...(input.instructions === undefined
      ? {}
      : {
          instructions: configurationText(
            input.instructions,
            "habit.instructions",
            4000,
          ),
        }),
    ...(input.schedule === undefined
      ? {}
      : { schedule: habitSchedule(input.schedule) }),
    ...(input.enabled === undefined
      ? {}
      : { enabled: input.enabled as boolean }),
  };
}

/** Neither editing nor triggering recurring work can raise its saved permission. */
export function habitRuntimeMode(
  source: RuntimeMode,
  current?: Habit,
): RuntimeMode {
  if (!RUNTIME_MODES.includes(source))
    throw new Error("Invalid caller permission mode");
  const saved = current?.runtimeMode ?? "full-access";
  return RUNTIME_MODES.indexOf(saved) < RUNTIME_MODES.indexOf(source)
    ? saved
    : source;
}

export function configuredHabit(
  list: Habit[],
  input: NonNullable<ReturnType<typeof habitInput>>,
  sourceMode: RuntimeMode,
  now: number,
  lookup: "monos.all" | "monos.list" = "monos.list",
): Habit {
  const matches = input.id
    ? list.filter((entry) => entry.id === input.id)
    : list.filter((entry) => entry.name === input.name);
  if (matches.length > 1)
    throw new Error(
      `More than one habit has that name. Pass habit.id from ${lookup}`,
    );
  const current = matches[0];
  if (input.id && !current)
    throw new Error(`No habit with that id. Use ${lookup}`);
  if (!current && (!input.name || !input.instructions || !input.schedule)) {
    throw new Error("A new habit requires name, instructions and schedule");
  }
  if (!current && list.length >= HABITS_MAX)
    throw new Error(`A Mono can have at most ${HABITS_MAX} habits`);
  const runtimeMode = habitRuntimeMode(sourceMode, current);
  const next: Habit = current
    ? { ...current, ...input, runtimeMode }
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
        runtimeMode,
      };
  if (current && (input.schedule || (next.enabled && !current.enabled))) {
    next.nextRunAt = nextHabitRunAt(next.schedule, now);
  }
  return next;
}

export function habitSummary(habit: Habit) {
  return {
    id: habit.id,
    name: habit.name,
    instructions: habit.instructions,
    schedule: habitScheduleLabel(habit.schedule),
    enabled: habit.enabled,
    runtimeMode: habit.runtimeMode ?? "full-access",
  };
}

/** Ordinary operator threads configure only a Mono dedicated to their project. */
export async function handleAgentMonos(
  source: Session,
  action: "monos.list" | "monos.configure",
  input: Record<string, unknown>,
  host: AgentAppHost,
  client: boolean,
): Promise<unknown> {
  const { monos, habits } = host;
  if (!monos || !habits)
    throw new Error("Mono configuration is unavailable in this window");
  if (!isLocalProject(source.cwd)) {
    throw new Error("Mono configuration needs a local project session");
  }
  if (!monos.enabled()) {
    if (action === "monos.list") return { enabled: false, monos: [] };
    throw new Error("Monos are turned off; enable Monos in Settings first");
  }
  const assertScope = (id: string) => {
    if (!monos.enabled()) throw new Error("Monos are turned off");
    return scopedMono(id, source.cwd);
  };
  const readSoul = async (id: string) => {
    // Migrate standing instructions still on a legacy profile before treating
    // a missing file as a blank slate. Leave genuinely new files unseeded.
    if (assertScope(id).instructions) {
      const files = await host.agentFiles(id);
      return { text: files.soul, hash: files.soulHash };
    }
    return host.readAgentFile(id, "SOUL.md");
  };
  const view = async (id: string) => {
    assertScope(id);
    const [soul, entries] = await Promise.all([readSoul(id), habits.load(id)]);
    const mono = assertScope(id);
    return {
      id,
      name: monoLook(mono).name,
      job: mono.job ?? null,
      asks: mono.asks ?? [],
      project: mono.projects[0],
      instructions: soul.text ?? "",
      soulHash: soul.hash,
      habits: entries.map(habitSummary),
    };
  };
  if (action === "monos.list") {
    const roster = listMonos().filter((mono) =>
      exclusiveProject(mono, source.cwd),
    );
    return {
      enabled: true,
      monos: await Promise.all(roster.map((mono) => view(mono.id))),
    };
  }
  if (!RUNTIME_MODES.includes(source.runtimeMode))
    throw new Error("Invalid caller permission mode");
  const requireAllowedHarness = (harness: HarnessId) => {
    if (client && !CLIENT_HARNESSES.includes(harness)) {
      throw new Error("This client project requires a Claude or Codex Mono");
    }
  };
  // A new chat inherits the caller's provider. An existing one keeps its own.
  requireAllowedHarness(source.harness);
  return withMonoConfigurationLock(
    async () => {
      if (!monos.enabled()) throw new Error("Monos are turned off");
      const id =
        input.id === undefined
          ? undefined
          : configurationText(input.id, "id", 128);
      const name =
        input.name === undefined
          ? undefined
          : configurationText(input.name, "name", 80);
      const instructions =
        input.instructions === undefined
          ? undefined
          : configurationText(input.instructions, "instructions", 12_000);
      // SOUL also influences consumers configured independently in other windows.
      // Restricted sessions can configure scoped habits, but cannot replace SOUL.
      if (instructions !== undefined && source.runtimeMode !== "full-access") {
        throw new Error(
          "Standing instructions require Full access. Use habit.instructions for recurring work with this session's permissions, or change the session permissions in MonoCode.",
        );
      }
      const expectedSoulHash =
        input.expectedSoulHash === undefined
          ? undefined
          : configurationText(input.expectedSoulHash, "expectedSoulHash", 256);
      const habit = habitInput(input.habit);
      const intro = monoIntroInput(input);
      if (!id && !name)
        throw new Error(
          "Creating a Mono requires name; use id from monos.list to update one",
        );
      const matches = id
        ? [assertScope(id)]
        : listMonos().filter(
            (mono) =>
              exclusiveProject(mono, source.cwd) &&
              monoLook(mono).name === name,
          );
      if (matches.length > 1)
        throw new Error(
          "More than one Mono has that name; pass id from monos.list",
        );
      const existing = matches[0];
      const now = (host.now?.() ?? new Date()).getTime();
      // Validate the complete change before creating a roster entry or writing files.
      if (habit) {
        const entries = existing ? await habits.load(existing.id) : [];
        configuredHabit(entries, habit, source.runtimeMode, now);
      }
      if (existing) assertScope(existing.id);
      const mono = existing ?? createMono([source.cwd]);
      const monoId = mono.id;
      if (!existing) updateMono(monoId, (current) => ({ ...current, name }));
      // Establish the actual saved consumer before inspecting or changing SOUL.
      // Keep this quiet conversation on failure so a retry can safely reuse it.
      const session = await monos.prepare(monoId);
      assertScope(monoId);
      if (client) requireAllowedHarness(session.harness);
      if (instructions !== undefined) {
        const soul = await readSoul(monoId);
        assertScope(monoId);
        if (soul.text?.trim() !== instructions) {
          // Only an absent file can be initialized without a caller-provided hash.
          // Empty existing files and concurrent writers still require conflict protection.
          if (
            (soul.text !== null || expectedSoulHash !== undefined) &&
            expectedSoulHash !== soul.hash
          ) {
            throw new Error(
              "Read monos.list and pass its soulHash as expectedSoulHash before replacing instructions",
            );
          }
          await host.writeAgentFile(monoId, "SOUL.md", instructions, soul.hash);
        }
      }
      assertScope(monoId);
      if (habit) {
        await habits.update(monoId, (list) => {
          assertScope(monoId);
          const next = configuredHabit(list, habit, source.runtimeMode, now);
          if (client) next.clientOnly = true;
          return {
            habits: list.some((entry) => entry.id === next.id)
              ? list.map((entry) => (entry.id === next.id ? next : entry))
              : [...list, next],
            result: next,
          };
        });
      }
      assertScope(monoId);
      if ((existing && name) || Object.keys(intro).length) {
        updateMono(monoId, (current) => ({
          ...current,
          ...(name ? { name } : {}),
          ...intro,
        }));
      }
      return {
        mono: await view(monoId),
        created: !existing,
        note: "Configured without starting a turn. Enabled habits run on schedule while MonoCode is open, using their saved permissions and your provider allowance.",
      };
    },
    { requireShared: true },
  );
}

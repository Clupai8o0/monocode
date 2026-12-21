import {
  findMono,
  listMonos,
  loadOpenMono,
  removeMono,
  reorderMonos,
  saveOpenMono,
  updateMono,
  type Mono,
} from "../model/mono";
import { rememberMonoWorkers } from "../model/monoContributions";
import { editMonoFile } from "../model/monoFiles";
import { loadHabits, updateHabits, type Habit } from "../model/monoHabits";
import { pastChats, rememberPastChat } from "../model/monoPastChats";
import { STARTER_MONOS } from "./allStarterMonos";
import { AUDITOR_MONO } from "./auditorMono";
import { COACH_MONO } from "./coachMono";
import { DOJO_MONO } from "./dojoMono";
import { FIXER_MONO } from "./fixerMono";
import { GRAFT_MONO } from "./graftMono";
import { KICKOFF_MONO } from "./kickoffMono";
import { MONO_MAKER } from "./makerMono";
import { mergeStarterMemory } from "./mergeStarterMemory";
import {
  COMBINED_SOULS_KEY,
  isStockSoul,
  MERGED_MONOS_KEY,
  readMonoMarker,
  renameSidebarFolders,
} from "./readableMonos";
import { moveWorktreeMarker } from "./starterHabits";
import { starterMonoId, withMonoConfigurationLock, type StarterMono } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";
import { WORKFLOW_COACH_MONO } from "./workflowCoachMono";

export { MERGED_MONOS_KEY };

const GROUPS = [
  {
    spec: FIXER_MONO,
    original: AUDITOR_MONO,
    absorbed: [GRAFT_MONO],
    also: "Review and fix bugs, resolve Git merge conflicts and check worktrees safely.",
  },
  {
    spec: COACH_MONO,
    original: WORKFLOW_COACH_MONO,
    absorbed: [DOJO_MONO, MONO_MAKER],
    also: "Teach coding, review workflows and help design and set up new Monos.",
  },
];

type Group = (typeof GROUPS)[number];
type Prepare = (monoId: string) => Promise<unknown>;

/** Only change the rail order when it still matches the seven original starters. */
function originalOrder(): boolean {
  const ids = [
    KICKOFF_MONO, MONO_MAKER, SWEEP_MONO, DOJO_MONO, GRAFT_MONO, AUDITOR_MONO, WORKFLOW_COACH_MONO,
  ].map(starterMonoId);
  const rail = listMonos().filter((mono) => ids.includes(mono.id));
  return ids.every((id, index) => !!id && rail[index]?.id === id);
}

function survivorId({ spec, absorbed }: Group) {
  const existing = starterMonoId(spec);
  if (existing) return existing;
  for (const other of absorbed) {
    const id = starterMonoId(other);
    if (!id) continue;
    const marker = JSON.stringify({ id });
    localStorage.setItem(spec.key, marker);
    // The imported key takes precedence, including when its old id was deleted.
    if (spec.legacyKey && localStorage.getItem(spec.legacyKey) !== null)
      localStorage.setItem(spec.legacyKey, marker);
    return id;
  }
}

function stock(group: Group, text: string) {
  return [group.spec, group.original, ...group.absorbed].some((spec) => isStockSoul(spec, text));
}

async function upgradeSurvivor(group: Group, survivor: Mono) {
  const { spec, original, absorbed, also } = group;
  const prior = absorbed.find((item) => starterMonoId(item) === survivor.id) ?? original;
  const instructions = (text: string) => {
    if (!text.trim() || stock(group, text)) return spec.soul;
    const section = `## Also now\n${also}`;
    return text.includes(section) ? text : `${text}\n\n${section}`;
  };
  let soul = "";
  await editMonoFile(survivor.id, "soul", (text) => {
    soul = instructions(text || findMono(survivor.id)?.instructions || "");
    return soul;
  });
  const updated = updateMono(survivor.id, (mono) => ({
    ...mono,
    name: spec.name,
    job: spec.job,
    mascot: spec.mascot,
    color: mono.color === prior.color ? spec.color : mono.color,
    instructions: mono.instructions && !stock(group, mono.instructions)
      ? instructions(mono.instructions) : soul,
  }));
  if (!updated) throw new Error("Could not save the combined Mono");
  renameSidebarFolders(survivor, survivor.name ?? prior.name, spec.name);
}

function copyChats(id: string, source: Mono, name: string) {
  const chats = pastChats(source.id, { strict: true });
  if (source.sessionId)
    chats.unshift({ id: source.sessionId, title: "Conversation", at: Date.now() });
  const known = new Set(pastChats(id).map((chat) => chat.id));
  const additions = chats.filter((chat) => !known.has(chat.id))
    .map((chat) => ({ ...chat, title: `${name}: ${chat.title}` }));
  if (additions.length) rememberPastChat(id, additions);
}

async function copyHabits(id: string, incoming: Habit[]): Promise<Habit[]> {
  if (!incoming.length) return [];
  return updateHabits(id, (habits) => {
    const additions: Habit[] = [];
    for (const next of incoming) {
      // Same job only: a habit with other instructions or limits is kept.
      const duplicate = habits.some((current) =>
        current.name === next.name &&
        current.instructions === next.instructions &&
        current.runtimeMode === next.runtimeMode &&
        current.clientOnly === next.clientOnly &&
        JSON.stringify(current.schedule) === JSON.stringify(next.schedule),
      );
      if (duplicate) continue;
      const collision = habits.some((current) => current.id === next.id);
      additions.push(collision ? { ...next, id: crypto.randomUUID() } : next);
    }
    return { habits: [...habits, ...additions], result: additions };
  }, { strict: true });
}

async function absorb(
  group: Group,
  id: string,
  source: Mono,
  old: StarterMono,
  done: Set<string>,
  prepare?: Prepare,
) {
  const name = source.name?.trim() || old.name;
  copyChats(id, source, name);
  const incoming = await loadHabits(source.id, { strict: true });
  // A Mono without a persisted conversation is invisible to the scheduler.
  if (incoming.length && !findMono(id)?.sessionId && prepare) await prepare(id);
  await mergeStarterMemory(id, source, name, (text) => stock(group, text));

  // Re-read after file I/O. Never retire a chat that changed during the copy.
  const current = findMono(source.id);
  if (!current || current.sessionId !== source.sessionId ||
      starterMonoId(group.spec) !== id || starterMonoId(old) !== source.id)
    throw new Error("Starter changed during merge");
  const saved = updateMono(id, (mono) => ({
    ...mono,
    projects: [...mono.projects, ...current.projects],
  }));
  if (!saved) throw new Error("Could not save the merged projects");
  const workers = rememberMonoWorkers(source.id, [], { merging: true });
  rememberMonoWorkers(id, workers, { merging: true });
  if (!localStorage.getItem(old.key))
    localStorage.setItem(old.key, JSON.stringify({ id: source.id }));
  if (old === GRAFT_MONO) moveWorktreeMarker(source.id, id);

  // Publish schedules last. A failed memory copy must never leave two live checks.
  // A habit paused or edited during the copy waits for the next launch.
  const again = await loadHabits(source.id, { strict: true });
  if (JSON.stringify(again) !== JSON.stringify(incoming))
    throw new Error("Habits changed during merge");
  const added = await copyHabits(id, incoming);
  let marked = false;
  try {
    const latest = findMono(source.id);
    if (!latest || latest.sessionId !== source.sessionId || !findMono(id))
      throw new Error("Starter changed while saving habits");
    // An edit while the copy was written undoes the copy and retries next launch.
    const after = await loadHabits(source.id, { strict: true });
    if (JSON.stringify(after) !== JSON.stringify(incoming))
      throw new Error("Habits changed while saving");
    localStorage.setItem(MERGED_MONOS_KEY, JSON.stringify([...done, source.id]));
    marked = true;
    removeMono(source.id);
    if (findMono(source.id)) throw new Error("Could not retire the old starter");
    done.add(source.id);
  } catch (error) {
    if (marked) localStorage.setItem(MERGED_MONOS_KEY, JSON.stringify([...done]));
    if (added.length) {
      await updateHabits(id, (habits) => ({
        habits: habits.filter((habit) => !added.some((copy) =>
          copy.id === habit.id && JSON.stringify(copy) === JSON.stringify(habit),
        )),
        result: undefined,
      }), { strict: true });
    }
    throw error;
  }
  renameSidebarFolders(current, name, saved.name ?? group.spec.name, id);
  if (loadOpenMono() === source.id) saveOpenMono(id);
}

/** Run after readable names and before weekly habits, including after move-in. */
export function mergeStarterMonos(prepare?: Prepare): Promise<void> {
  return withMonoConfigurationLock(async () => {
    const done = readMonoMarker(MERGED_MONOS_KEY);
    // Apply defaults once per survivor, even when every donor was deleted.
    const upgraded = readMonoMarker(COMBINED_SOULS_KEY);
    const reorder = !upgraded.size && originalOrder();
    for (const group of GROUPS) {
      let id;
      try {
        id = survivorId(group);
        if (!id) continue;
        const survivor = findMono(id);
        if (!survivor) continue;
        if (!upgraded.has(id)) {
          // New seeds already carry the combined soul. Keep their lazy file setup.
          if (survivor.instructions !== group.spec.soul || survivor.name !== group.spec.name ||
              group.absorbed.some((spec) => starterMonoId(spec)))
            await upgradeSurvivor(group, survivor);
          upgraded.add(id);
          localStorage.setItem(COMBINED_SOULS_KEY, JSON.stringify([...upgraded]));
        }
      } catch {
        continue;
      }
      for (const old of group.absorbed) {
        const from = starterMonoId(old);
        if (!from || from === id || done.has(from)) continue;
        const source = findMono(from);
        if (!source) continue;
        try {
          await absorb(group, id, source, old, done, prepare);
        } catch {
          // Other Monos can still merge. Retry just this source on next launch.
        }
      }
    }
    if (reorder) {
      const ids = STARTER_MONOS.map(starterMonoId).filter((id): id is string => !!id);
      if (ids.length === STARTER_MONOS.length) reorderMonos(ids);
    }
  }).catch(() => undefined);
}

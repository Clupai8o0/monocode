import {
  MOVE_IN_KEY,
  moveInStatus,
  shouldOfferMoveIn,
} from "../../moveIn/model/moveIn";
import { loadMonosEnabled } from "../../settings/model/settings";
import { enforcesDangerGuard } from "../../../integrations/harness/core/dangerGuard";
import { readAgentFile, writeAgentFile } from "../model/monoFiles";
import {
  HABITS_MAX,
  habitSchedule,
  newHabit,
  parseHabits,
  serializeHabits,
} from "../model/monoHabits";
import { findMono } from "../model/mono";
import { COACH_MONO } from "./coachMono";
import { FIXER_MONO } from "./fixerMono";
import { GRAFT_MONO } from "./graftMono";
import { starterMonoId, withMonoConfigurationLock } from "./starterMono";
import { SWEEP_MONO } from "./sweepMono";

const KEY = "monocode.starterHabits.v1";
const WEEKLY = [
  {
    mono: COACH_MONO,
    key: "review",
    name: "Weekly workflow review",
    dayOfWeek: 1,
    time: "09:00",
    instructions: `Review the last week with app chats.recent --json '{"days":7,"limit":100}' and app chats.read --json '{"sessionId":"...","only":"user"}'. Follow your review steps. Suggest fixes on the Ready list only. Change nothing yourself.`,
  },
  {
    mono: SWEEP_MONO,
    key: "disk",
    name: "Disk check",
    dayOfWeek: 0,
    time: "10:00",
    instructions:
      'Survey only. Run `df -k /` and `du -k -d 1 "$HOME/Library/Caches" "$HOME/Library/Developer/Xcode/DerivedData"`. Show a short table of free space, safe items and sizes only if less than 40 GB is free or an item over 5 GB looks safe to clear. Change nothing. Delete nothing.',
  },
  {
    mono: FIXER_MONO,
    key: "worktrees",
    name: "Worktree check",
    dayOfWeek: 5,
    time: "16:00",
    instructions: `Check your projects. If you have none, use the rail projects from app projects.look or stay quiet if unavailable. Run git -C "<project>" worktree list --porcelain, then git --no-optional-locks -C "<tree>" status and git -C "<tree>" merge-base --is-ancestor HEAD "<target>". Report only stopped merges and clean, merged, inactive worktrees that look safe to remove. Skip uncertain cases. Change nothing.`,
  },
];

type Prepare = (monoId: string) => Promise<unknown>;

/** Even a renamed or deleted check has already been offered once. */
export function moveWorktreeMarker(from: string, to: string) {
  const done: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  if (Array.isArray(done) && done.includes(`${from}:worktrees`) && !done.includes(`${to}:worktrees`))
    localStorage.setItem(KEY, JSON.stringify([...done, `${to}:worktrees`]));
}

async function seedHabit(spec: (typeof WEEKLY)[number], prepare: Prepare) {
  const id = starterMonoId(spec.mono);
  if (!id || !loadMonosEnabled()) return;
  // A failed merge leaves the old check active until the next launch.
  if (spec.mono === FIXER_MONO) {
    const pending = starterMonoId(GRAFT_MONO);
    if (pending && pending !== id) return;
  }
  const marker = `${id}:${spec.key}`;
  const done: unknown = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  if (!Array.isArray(done) || done.includes(marker)) return;
  // A move-in can bring the same starter under another id. One check a week is
  // enough, so the new one waits while the first still exists.
  if (done.some((entry) => typeof entry === "string" && entry.endsWith(`:${spec.key}`) &&
      findMono(entry.slice(0, -spec.key.length - 1)))) return;

  const file = await readAgentFile(id, "habits.json");
  const habits = parseHabits(file.text);
  if (!habits.some((habit) => habit.name === spec.name)) {
    // Never replace an unreadable or partially understood file during launch.
    const raw: unknown = file.text?.trim() ? JSON.parse(file.text) : [];
    if (
      !Array.isArray(raw) ||
      raw.length !== habits.length ||
      habits.length >= HABITS_MAX
    )
      return;
    const chat = await prepare(id);
    if (!loadMonosEnabled() || starterMonoId(spec.mono) !== id) return;
    const habit = newHabit(
      {
        name: spec.name,
        instructions:
          spec.instructions +
          " Reply with the quiet marker when there is nothing worth saying.",
        schedule: habitSchedule({
          kind: "weekly",
          dayOfWeek: spec.dayOfWeek,
          time: spec.time,
        }),
      },
      Date.now(),
    );
    // A provider without the check on commands that cannot be undone keeps
    // this look-only habit asking first.
    const harness =
      chat && typeof chat === "object" && "harness" in chat ? chat.harness : undefined;
    if (!enforcesDangerGuard(harness)) habit.runtimeMode = "supervised";
    await writeAgentFile(
      id,
      "habits.json",
      serializeHabits([...raw, habit]),
      file.hash,
    );
  }
  localStorage.setItem(KEY, JSON.stringify([...done, marker]));
}

/** A failed preparation or conflicting edit leaves just that habit for next launch. */
export async function seedStarterHabits(prepare: Prepare): Promise<void> {
  try {
    if (!loadMonosEnabled()) return;
    // Dismissing the offer while the status loads still defers setup to next launch.
    const moveAtLaunch = localStorage.getItem(MOVE_IN_KEY);
    if (
      shouldOfferMoveIn(await moveInStatus(), { getItem: () => moveAtLaunch })
    )
      return;
    await withMonoConfigurationLock(async () => {
      for (const spec of WEEKLY) {
        await seedHabit(spec, prepare).catch(() => undefined);
      }
    });
  } catch {
    // A missing move-in status or lock must not interrupt launch.
  }
}

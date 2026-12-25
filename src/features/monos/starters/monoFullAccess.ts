import type { RuntimeMode } from "../../sessions/model/session";
import { findMono, listMonos, monoForSession } from "../model/mono";
import { readAgentFile, writeAgentFile } from "../model/monoFiles";
import { parseHabits, serializeHabits, type Habit } from "../model/monoHabits";
import { withMonoConfigurationLock } from "./starterMono";

/**
 * Monos used to start on Auto and their starter habits on Supervised, so they
 * asked before ordinary commands. They now work with full access and ask only
 * before a command that cannot be undone. The Monos that existed when this
 * arrived are moved over once; a mode the user picks afterwards is kept.
 */
const KEY = "monocode.monoFullAccess.v1";

type Waiting = { chats: string[]; habits: string[] };

function ids(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === "string")
    : [];
}

function waiting(): Waiting | undefined {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!saved || typeof saved !== "object") return undefined;
    const record = saved as Record<string, unknown>;
    return { chats: ids(record.chats), habits: ids(record.habits) };
  } catch {
    return undefined;
  }
}

function save(record: Waiting) {
  try {
    localStorage.setItem(KEY, JSON.stringify(record));
  } catch {
    // Without storage the move is tried again next launch.
  }
}

function settled(kind: keyof Waiting, monoId: string) {
  const record = waiting();
  if (!record || !record[kind].includes(monoId)) return;
  save({ ...record, [kind]: record[kind].filter((id) => id !== monoId) });
}

/** Lists the Monos to move, once. A Mono made later keeps the mode it was given. */
export function beginMonoAccessLift(): void {
  if (waiting()) return;
  const all = listMonos().map((mono) => mono.id);
  save({ chats: all, habits: [...all] });
}

/** Loaded Mono chats still waiting for the move. Each is reported once. */
export function monoChatsToLift(
  sessions: readonly { id: string; runtimeMode: RuntimeMode }[],
): string[] {
  const record = waiting();
  if (!record?.chats.length) return [];
  const lift: string[] = [];
  for (const session of sessions) {
    const monoId = monoForSession(session.id)?.id;
    if (!monoId || !record.chats.includes(monoId)) continue;
    settled("chats", monoId);
    if (session.runtimeMode !== "full-access") lift.push(session.id);
  }
  return lift;
}

/** A failed read or a conflicting edit leaves that Mono for the next launch. */
export async function liftHabitAccess(): Promise<void> {
  const record = waiting();
  if (!record?.habits.length) return;
  await withMonoConfigurationLock(async () => {
    for (const monoId of record.habits) {
      try {
        if (findMono(monoId)) {
          const file = await readAgentFile(monoId, "habits.json");
          const habits = parseHabits(file.text);
          // Never rewrite an unreadable or partially understood file.
          const raw: unknown = file.text?.trim() ? JSON.parse(file.text) : [];
          if (!Array.isArray(raw) || raw.length !== habits.length) continue;
          if (habits.some((habit) => (habit.runtimeMode ?? "full-access") !== "full-access")) {
            await writeAgentFile(
              monoId,
              "habits.json",
              // The saved entries, not the parsed ones, so nothing else changes.
              serializeHabits(
                (raw as Habit[]).map((entry) =>
                  entry && typeof entry === "object" && "runtimeMode" in entry
                    ? { ...entry, runtimeMode: "full-access" }
                    : entry,
                ),
              ),
              file.hash,
            );
          }
        }
        settled("habits", monoId);
      } catch {
        // Retried next launch.
      }
    }
  }).catch(() => undefined);
}

// @vitest-environment happy-dom
import { beforeEach, afterEach, expect, it, vi } from "vitest";
import * as tauri from "@tauri-apps/api/core";
import { createMono, saveMonoSessionId } from "../model/mono";
import { parseHabits, serializeHabits, newHabit, habitSchedule } from "../model/monoHabits";
import {
  beginMonoAccessLift,
  liftHabitAccess,
  monoChatsToLift,
} from "./monoFullAccess";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const files = new Map<string, string>();
let conflict = false;

function habit(name: string, runtimeMode?: "supervised" | "auto" | "full-access") {
  const made = newHabit(
    {
      name,
      instructions: "Look, change nothing.",
      schedule: habitSchedule({ kind: "weekly", dayOfWeek: 5, time: "16:00" }),
    },
    Date.now(),
  );
  return runtimeMode ? { ...made, runtimeMode } : made;
}

beforeEach(() => {
  localStorage.clear();
  files.clear();
  conflict = false;
  vi.mocked(tauri.invoke).mockImplementation(async (command, raw) => {
    const args = raw as { mono: string; text: string };
    if (command === "mono_read") return { text: files.get(args.mono) ?? null, hash: "hash" };
    if (command === "mono_save") {
      if (conflict) throw new Error("conflict");
      files.set(args.mono, args.text);
      return "saved";
    }
    throw new Error(String(command));
  });
});
afterEach(() => vi.restoreAllMocks());

it("moves each existing Mono chat to full access once, and keeps a later choice", () => {
  const mono = createMono([]);
  saveMonoSessionId(mono.id, "mono-chat");
  // Nothing moves before the list of Monos to move is written.
  expect(monoChatsToLift([{ id: "mono-chat", runtimeMode: "auto", harness: "claude" }])).toEqual([]);
  beginMonoAccessLift();
  expect(
    monoChatsToLift([
      { id: "mono-chat", runtimeMode: "auto", harness: "claude" },
      { id: "project-chat", runtimeMode: "supervised", harness: "claude" },
    ]),
  ).toEqual(["mono-chat"]);
  // The user lowering it afterwards is theirs to keep.
  expect(monoChatsToLift([{ id: "mono-chat", runtimeMode: "supervised", harness: "claude" }])).toEqual([]);
});

it("leaves a Mono made later on the mode it was given", () => {
  beginMonoAccessLift();
  const later = createMono([]);
  saveMonoSessionId(later.id, "later-chat");
  beginMonoAccessLift();
  expect(monoChatsToLift([{ id: "later-chat", runtimeMode: "supervised", harness: "claude" }])).toEqual([]);
});

it("moves saved habits to full access once and changes nothing else", async () => {
  const mono = createMono([]);
  const kept = habit("Already open");
  const asked = { ...habit("Worktree check", "supervised"), enabled: false };
  files.set(mono.id, serializeHabits([kept, asked]));
  beginMonoAccessLift();
  await liftHabitAccess(() => "claude");
  const [first, second] = parseHabits(files.get(mono.id));
  expect(first).toEqual(kept);
  expect(second).toEqual({ ...asked, runtimeMode: "full-access" });

  // A habit set lower afterwards stays as it was set.
  files.set(mono.id, serializeHabits([{ ...asked, runtimeMode: "auto" }]));
  await liftHabitAccess(() => "claude");
  expect(parseHabits(files.get(mono.id))[0].runtimeMode).toBe("auto");
});

it("tries a Mono again next launch when its habits could not be saved", async () => {
  const mono = createMono([]);
  files.set(mono.id, serializeHabits([habit("Disk check", "supervised")]));
  beginMonoAccessLift();
  conflict = true;
  await liftHabitAccess(() => "claude");
  expect(parseHabits(files.get(mono.id))[0].runtimeMode).toBe("supervised");
  conflict = false;
  await liftHabitAccess(() => "claude");
  expect(parseHabits(files.get(mono.id))[0].runtimeMode).toBe("full-access");
});

it("never rewrites a habits file it cannot fully read", async () => {
  const mono = createMono([]);
  const text = JSON.stringify([habit("Disk check", "supervised"), { broken: true }]);
  files.set(mono.id, text);
  beginMonoAccessLift();
  await liftHabitAccess(() => "claude");
  expect(files.get(mono.id)).toBe(text);
});

it("leaves a Mono on a provider without the check as it was", async () => {
  const mono = createMono([]);
  saveMonoSessionId(mono.id, "cursor-chat");
  const text = serializeHabits([habit("Disk check", "supervised")]);
  files.set(mono.id, text);
  beginMonoAccessLift();
  expect(
    monoChatsToLift([{ id: "cursor-chat", runtimeMode: "auto", harness: "cursor" }]),
  ).toEqual([]);
  await liftHabitAccess(() => "cursor");
  expect(files.get(mono.id)).toBe(text);
  // Settled: a later switch to Claude does not move them behind the user's back.
  await liftHabitAccess(() => "claude");
  expect(files.get(mono.id)).toBe(text);
});

it("waits for a Mono whose provider is not known yet", async () => {
  const mono = createMono([]);
  files.set(mono.id, serializeHabits([habit("Disk check", "supervised")]));
  beginMonoAccessLift();
  await liftHabitAccess(() => undefined);
  expect(parseHabits(files.get(mono.id))[0].runtimeMode).toBe("supervised");
  await liftHabitAccess(() => "codex");
  expect(parseHabits(files.get(mono.id))[0].runtimeMode).toBe("full-access");
});

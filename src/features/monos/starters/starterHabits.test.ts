// @vitest-environment happy-dom
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMono, removeMono, saveMonoSessionId } from "../model/mono";
import { dueHabits, loadHabits, QUIET_MARKER, serializeHabits } from "../model/monoHabits";
import { saveMonosEnabled } from "../../settings/model/settings";
import { MOVE_IN_KEY } from "../../moveIn/model/moveIn";
import { COACH_MONO } from "./coachMono";
import { FIXER_MONO } from "./fixerMono";
import { SWEEP_MONO } from "./sweepMono";
import { seedStarterMonos, starterMonoId } from "./starterMono";
import { seedStarterHabits } from "./starterHabits";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...await original<typeof import("@tauri-apps/api/core")>(), invoke,
}));

const files = new Map<string, string>();
let chatHarness = "claude";
const prepare = vi.fn(async (id: string) => {
  saveMonoSessionId(id, "chat-" + id);
  return { harness: chatHarness };
});
const markers = () => JSON.parse(localStorage.getItem("monocode.starterHabits.v1") ?? "[]");
const now = new Date(2026, 9, 5, 9).getTime();

beforeEach(async () => {
  localStorage.clear();
  files.clear();
  vi.spyOn(Date, "now").mockReturnValue(now);
  prepare.mockClear();
  invoke.mockReset().mockImplementation(async (command, args) => {
    if (command === "move_in_status") return { sourceFound: false };
    if (command === "mono_read") return { text: files.get(args.mono) ?? null, hash: "hash" };
    if (command === "mono_save") {
      expect(prepare).toHaveBeenCalledWith(args.mono);
      expect(args.expectedHash).toBe("hash");
      files.set(args.mono, args.text);
      return "saved";
    }
    throw new Error(command);
  });
  await seedStarterMonos();
});
afterEach(() => vi.restoreAllMocks());

it("keeps a starter habit asking first on a provider without the command check", async () => {
  chatHarness = "cursor";
  try {
    await seedStarterHabits(prepare);
  } finally {
    chatHarness = "claude";
  }
  const [habit] = await loadHabits(starterMonoId(FIXER_MONO)!);
  expect(habit.runtimeMode).toBe("supervised");
});

it("prepares quiet chats once, then adds full-access habits due strictly in the future", async () => {
  await Promise.all([seedStarterHabits(prepare), seedStarterHabits(prepare)]);
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(markers()).toHaveLength(3);
  for (const [spec, name, dayOfWeek, time, command] of [
    [COACH_MONO, "Weekly workflow review", 1, "09:00", "app chats.read"],
    [SWEEP_MONO, "Disk check", 0, "10:00", "df -k /"],
    [FIXER_MONO, "Worktree check", 5, "16:00", "worktree list --porcelain"],
  ] as const) {
    const id = starterMonoId(spec)!;
    const list = await loadHabits(id);
    expect(list).toHaveLength(1);
    const [habit] = list;
    expect(habit).toMatchObject({
      name, enabled: true,
      schedule: { scheduleKind: "weekly", dayOfWeek, time },
    });
    // No saved mode: the run uses full access, and still asks before a
    // command that cannot be undone.
    expect(habit.runtimeMode).toBeUndefined();
    expect(habit.nextRunAt).toBeGreaterThan(now);
    expect(dueHabits(list, now).run).toEqual([]);
    expect(habit.instructions).toContain(command);
    expect(habit.instructions).toMatch(/change nothing/i);
    expect(habit.instructions).toMatch(/quiet marker when there is nothing worth saying\.$/);
    expect(habit.instructions).not.toContain(QUIET_MARKER);
    expect(markers()).toContainEqual(expect.stringMatching(new RegExp("^" + id + ":")));
  }
  const disk = files.get(starterMonoId(SWEEP_MONO)!)!;
  expect(disk).toMatch(/40 GB.*5 GB.*Delete nothing/);
});

it("preserves pauses, deletions and existing same-name habits without preparing them", async () => {
  await seedStarterHabits(prepare);
  const disk = starterMonoId(SWEEP_MONO)!;
  const review = starterMonoId(COACH_MONO)!;
  files.delete(disk);
  const [habit] = await loadHabits(review);
  files.set(review, serializeHabits([{ ...habit, enabled: false }]));
  const existing = createMono([]).id;
  localStorage.setItem(FIXER_MONO.legacyKey!, JSON.stringify({ id: existing }));
  files.set(existing, serializeHabits([{ ...habit, name: "Worktree check", instructions: "Mine" }]));
  prepare.mockClear();
  await seedStarterHabits(prepare);
  expect(files.has(disk)).toBe(false);
  expect((await loadHabits(review))[0].enabled).toBe(false);
  expect((await loadHabits(existing))[0].instructions).toBe("Mine");
  expect(markers()).toHaveLength(3);
  expect(prepare).not.toHaveBeenCalled();
  // The Mono that already has the check still exists, so a second one waits.
  files.delete(existing);
  await seedStarterHabits(prepare);
  expect(files.has(existing)).toBe(false);
});

it("skips deleted Monos, retries failures and seeds a replacement under its imported id", async () => {
  removeMono(starterMonoId(COACH_MONO)!);
  prepare.mockRejectedValueOnce(new Error("busy"));
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(1);
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(2);
  const imported = createMono([]).id;
  removeMono(starterMonoId(SWEEP_MONO)!);
  localStorage.setItem(SWEEP_MONO.legacyKey!, JSON.stringify({ id: imported }));
  await seedStarterHabits(prepare);
  expect((await loadHabits(imported))[0].name).toBe("Disk check");
  expect(markers()).toHaveLength(3);
});

it("waits while disabled, during a move-in offer and when its status cannot be read", async () => {
  saveMonosEnabled(false);
  await seedStarterHabits(prepare);
  saveMonosEnabled(true);
  invoke.mockResolvedValueOnce({ sourceFound: true, targetHasData: false });
  await seedStarterHabits(prepare);
  invoke.mockRejectedValueOnce(new Error("unavailable"));
  await seedStarterHabits(prepare);
  expect(prepare).not.toHaveBeenCalled();
  expect(markers()).toEqual([]);
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(3);
});

it("does not overwrite a broken file or mark a failed save", async () => {
  const id = starterMonoId(COACH_MONO)!;
  files.set(id, "broken");
  await seedStarterHabits(prepare);
  expect(files.get(id)).toBe("broken");
  expect(markers()).toHaveLength(2);
  files.delete(id);
  invoke.mockResolvedValueOnce({ sourceFound: false })
    .mockResolvedValueOnce({ text: null, hash: "old" }).mockRejectedValueOnce("conflict");
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(2);
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(3);
});

it("defers until next launch if the move offer closes while loading", async () => {
  invoke.mockImplementationOnce(async () => {
    localStorage.setItem(MOVE_IN_KEY, "dismissed");
    return { sourceFound: true, targetHasData: false };
  });
  await seedStarterHabits(prepare);
  expect(prepare).not.toHaveBeenCalled();
  invoke.mockResolvedValueOnce({ sourceFound: true, targetHasData: false });
  await seedStarterHabits(prepare);
  expect(markers()).toHaveLength(3);
});

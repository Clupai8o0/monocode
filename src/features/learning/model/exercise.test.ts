// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { beforeEach, expect, it, vi } from "vitest";
import demo from "./__fixtures__/demo-pack.json";
import { cancelExercise, exerciseRunnable, openExercise, runExercise } from "./exercise";
import { loadEvents } from "./progress";
import type { ExerciseRun, Pack } from "./types";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const pack = { pack: demo as Pack, dir: "/packs/demo" };
const link = pack.pack.units[0].steps[0];
const exercise = { title: "Match", dir: "start", file: "src/a.js", test: "node --test", tests: ["a.test.js"] };
const step = { ...link, exercise };
const args = { packDir: pack.dir, pack: "demo", step: "pairs", dir: "start" };
const ok: ExerciseRun = { exitCode: 0, output: "OK", timedOut: false, ms: 5 };

beforeEach(() => {
  vi.mocked(invoke).mockReset();
  localStorage.clear();
});

it("only runs steps with both a folder and a command", async () => {
  expect(exerciseRunnable()).toBe(false);
  expect(exerciseRunnable(link.exercise)).toBe(false);
  expect(exerciseRunnable({ ...exercise, test: " " })).toBe(false);
  expect(exerciseRunnable(exercise)).toBe(true);
  await expect(runExercise(pack, link, "id")).rejects.toThrow();
  expect(invoke).not.toHaveBeenCalled();
});

it("opens the scratch file, or the folder for a step with no file", async () => {
  const result = { scratch: "/scratch/demo/pairs", created: true };
  vi.mocked(invoke).mockResolvedValue(result);
  expect(await openExercise(pack, step)).toEqual({ ...result, file: result.scratch + "/src/a.js" });
  expect(invoke).toHaveBeenCalledWith("learn_exercise_open", { ...args, file: exercise.file });
  const folder = { ...step, exercise: { ...exercise, file: undefined } };
  expect((await openExercise(pack, folder)).file).toBe(result.scratch);
  await expect(openExercise(pack, { ...step, exercise: { ...exercise, file: "../a" } })).rejects.toThrow();
});

it.each([
  [ok, true], [{ ...ok, exitCode: 1 }, false], [{ ...ok, timedOut: true }, false],
  [{ ...ok, exitCode: null }, false],
] as const)("records exactly one outcome for %j", async (outcome, passed) => {
  vi.mocked(invoke).mockResolvedValueOnce(outcome);
  expect(await runExercise(pack, step, "run")).toEqual({ ...outcome, passed });
  expect(invoke).toHaveBeenCalledWith("learn_exercise_run", {
    ...args, runId: "run", file: exercise.file, test: exercise.test, tests: exercise.tests,
  });
  expect(loadEvents()).toMatchObject([{
    type: "exercise", pack: "demo", step: "pairs", result: passed ? "passed" : "failed",
  }]);
});

it("does not record a cancelled run or a launch error", async () => {
  let finish!: (outcome: ExerciseRun) => void;
  vi.mocked(invoke).mockReturnValueOnce(new Promise(resolve => { finish = resolve; }));
  const pending = runExercise(pack, step, "stop");
  await cancelExercise("stop");
  expect(invoke).toHaveBeenCalledWith("learn_exercise_cancel", { runId: "stop" });
  finish({ ...ok, exitCode: 1 });
  expect((await pending).passed).toBe(false);
  vi.mocked(invoke).mockRejectedValueOnce("Missing folder");
  await expect(runExercise(pack, step, "bad")).rejects.toBe("Missing folder");
  expect(loadEvents()).toEqual([]);
});

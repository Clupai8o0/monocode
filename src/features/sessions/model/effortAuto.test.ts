// @vitest-environment happy-dom
import { afterEach, expect, it } from "vitest";
import { createMono, updateMono } from "../../monos/model/mono";
import { clearHabitRun, markHabitRun } from "../../monos/model/monoHabits";
import { effortAutoFor } from "./effortAuto";

afterEach(() => {
  localStorage.clear();
  clearHabitRun("habit");
});

it("enables automatic effort for ordinary sessions", () => {
  expect(effortAutoFor("ordinary")).toBe(true);
  expect(effortAutoFor("ordinary", false)).toBe(true);
});

it("excludes ephemeral sessions", () => {
  expect(effortAutoFor("ordinary", true)).toBe(false);
});

it("excludes a Mono's conversation", () => {
  const mono = createMono();
  updateMono(mono.id, (entry) => ({ ...entry, sessionId: "mono" }));
  expect(effortAutoFor("mono")).toBe(false);
});

it("excludes habit runs even without an ephemeral flag", () => {
  markHabitRun("habit", "mono");
  expect(effortAutoFor("habit")).toBe(false);
});

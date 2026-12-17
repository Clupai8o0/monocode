import { expect, it } from "vitest";
import { DAY_MS, isDue, nextCardState } from "./schedule";

it("schedules 1, 3 and 7 days from each answer, then retires the card", () => {
  const at = 123;
  const missed = nextCardState(undefined, "missed", at);
  expect(missed).toEqual({ seen: 1, stage: 0, due: at + DAY_MS });
  expect(isDue(undefined, at)).toBe(false);
  expect(isDue(missed, missed.due - 1)).toBe(false);
  expect(isDue(missed, missed.due)).toBe(true);
  const first = nextCardState(missed, "had", missed.due);
  expect(first).toEqual({ seen: 2, stage: 1, due: at + 4 * DAY_MS });
  const second = nextCardState(first, "had", first.due);
  expect(second).toEqual({ seen: 3, stage: 2, due: at + 11 * DAY_MS });
  const learned = nextCardState(second, "had", second.due);
  expect(learned).toEqual({ seen: 4, stage: 3, due: Infinity });
  expect(isDue(learned, Number.MAX_SAFE_INTEGER)).toBe(false);
  expect(isDue(learned, Infinity)).toBe(false);
  expect(nextCardState(learned, "had", at).stage).toBe(3);
  expect(nextCardState(learned, "missed", at)).toEqual({ seen: 5, stage: 0, due: missed.due });
});

it("starts at stage one on a first success", () => {
  expect(nextCardState(undefined, "had", 0)).toEqual({ stage: 1, seen: 1, due: 3 * DAY_MS });
});

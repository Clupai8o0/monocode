import { describe, expect, it } from "vitest";
import type { LoadedPack, PackCard } from "../model/types";
import { advanceRound, dropFraction, patternDeck, ROUND_MS, startRound } from "./patternRush";

function demo(...answers: string[]): LoadedPack
{
  const steps = answers.map((answer, i) => {
    const id = String(i);
    const card: PackCard = { id, answer, kind: "pattern", prompt: "Card " + id };
    return { id, title: id, cards: [card], xp: 1 };
  });
  return {
    dir: "/demo",
    pack: { schema: 1, slug: "demo", title: "Demo", units: [{ id: "unit", title: "Unit", steps }] },
  };
}

const first = () => 0;
const last = () => 0.999;
const deck = patternDeck([demo("A", "B", "C", "D", "E")]);

describe("Pattern Rush", () => {
  it("needs distinct names and ignores non-pattern cards", () => {
    const pack = demo("A", " A ", "B");
    pack.pack.units[0].steps[2].cards[0].kind = "plan";
    expect(startRound(patternDeck([pack]), 0, first)).toBeUndefined();
    expect(startRound(patternDeck([]), 0, first)).toBeUndefined();
  });

  it.each([2, 3, 4])("uses %i unique names and keeps all matching problems", (size) => {
    const choices = ["A", "B", "C", "D"].slice(0, size);
    const round = startRound(patternDeck([demo("A", ...choices)]), 10, first)!;
    expect(round.lanes).toEqual(choices);
    expect(round.problems).toHaveLength(size + 1);
  });

  it("draws four lanes and a playable card with the injected random source", () => {
    const round = startRound(deck, 100, last)!;
    expect(round.lanes).toEqual(["E", "D", "C", "B"]);
    expect(round.problems[round.current].answer).toBe("B");
    expect(round.problems.every((p) => round.lanes.includes(p.answer))).toBe(true);
  });

  it("rewards fast correct answers, multiplies a combo, then resets it on a miss", () => {
    const start = startRound(deck, 100, first)!;
    expect(advanceRound(start, 200, first, 5)).toBe(start);
    expect(advanceRound(start, 200, first)).toBe(start);
    expect(dropFraction(start, 3100)).toBe(.5);
    const hit = advanceRound(start, 3100, first, 0);
    expect(hit).toMatchObject({ score: 150, correct: 1, combo: 1, misses: [], current: 1 });
    expect(hit.duration).toBeLessThan(start.duration);
    const twice = advanceRound(hit, 3100, first, 1);
    expect(twice.score).toBe(550);
    const miss = advanceRound(twice, 3200, first, 1);
    expect(miss).toMatchObject({ score: 550, correct: 2, combo: 0, misses: [{ card: "2", pack: "demo" }] });
    expect(start.score).toBe(0);
  });

  it("counts a late answer once, catches up after a stalled timer and stops on the third miss", () => {
    const start = startRound(deck, 0, first)!;
    const late = advanceRound(start, start.duration, first, 0);
    expect(late.current).toBe(1);
    expect(late.misses).toEqual([start.problems[0]]);
    const over = advanceRound(late, 20_000, first);
    expect(over.over).toBe(true);
    expect(over.misses).toEqual(start.problems.slice(0, 3));
    expect(advanceRound(over, 21_000, first, 0)).toBe(over);
  });

  it("ends at 60 seconds even with lives left and caps speed and multiplier", () => {
    let round = startRound(deck, 0, first)!;
    for (let i = 1; i < 60; i++) {
      round = advanceRound(round, i * 1000, first, round.current);
    }
    expect(round).toMatchObject({ over: false, correct: 59, duration: 1800 });
    const finish = advanceRound(round, ROUND_MS, first, round.current);
    expect(finish).toMatchObject({ over: true, score: round.score, misses: [] });
    expect(advanceRound(round, 59_000, first, round.current).score - round.score).toBe(1000);
  });
});

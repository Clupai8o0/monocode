import type { LoadedPack } from "../model/types";

export type Problem = { pack: string; card: string; prompt: string; answer: string };
export type Round = {
  lanes: string[];
  problems: Problem[];
  current: number;
  started: number;
  dropped: number;
  duration: number;
  score: number;
  combo: number;
  correct: number;
  misses: Problem[];
  over: boolean;
  last?: { lane: number; right: boolean; at: number };
};

export const ROUND_MS = 60_000;
export const LIVES = 3;
type Random = () => number;

export function patternDeck(packs: readonly LoadedPack[])
{
  const deck = new Map<string, Problem[]>();
  for (const { pack } of packs) {
    for (const unit of pack.units) {
      for (const step of unit.steps) {
        for (const card of step.cards) {
          const answer = card.answer.trim();
          if (card.kind !== "pattern" || !answer) {
            continue;
          }
          const group = deck.get(answer) ?? [];
          group.push({ pack: pack.slug, card: card.id, prompt: card.prompt, answer });
          deck.set(answer, group);
        }
      }
    }
  }
  return deck;
}

export function startRound(deck: ReturnType<typeof patternDeck>, now: number, rng: Random): Round | undefined
{
  if (deck.size < 2) {
    return;
  }
  // Draw without replacement. Small courses can start with two or three lanes.
  const names = [...deck.keys()];
  const lanes: string[] = [];
  while (names.length && lanes.length < 4) {
    lanes.push(names.splice(Math.floor(rng() * names.length), 1)[0]);
  }
  const problems = lanes.flatMap((answer) => deck.get(answer)!);
  return {
    lanes, problems, current: Math.floor(rng() * problems.length),
    started: now, dropped: now, duration: 6000,
    score: 0, combo: 0, correct: 0, misses: [], over: false,
  };
}

export function dropFraction(round: Round, now: number)
{
  return Math.max(0, Math.min(1, (now - round.dropped) / round.duration));
}

/** A tick or a zero-based lane choice. A late key can never answer the next card. */
export function advanceRound(round: Round, now: number, rng: Random, lane?: number): Round
{
  if (round.over) {
    return round;
  }
  const end = round.started + ROUND_MS;
  const bottom = round.dropped + round.duration;
  if (now >= end && end <= bottom) {
    return { ...round, over: true };
  }
  const expired = now >= bottom;
  if (!expired && (lane === undefined || !round.lanes[lane])) {
    return round;
  }
  const at = expired ? bottom : now;
  const problem = round.problems[round.current];
  const right = !expired && lane !== undefined && round.lanes[lane] === problem.answer;
  const combo = right ? round.combo + 1 : 0;
  const bonus = Math.round(100 * (1 - dropFraction(round, at)));
  const misses = right ? round.misses : [...round.misses, problem];
  const correct = round.correct + Number(right);
  // Offset by at least one so the next card always changes.
  const current = (round.current + 1 + Math.floor(rng() * (round.problems.length - 1))) % round.problems.length;
  const next = {
    ...round, current, combo, correct, misses, dropped: at,
    duration: Math.max(1800, 6000 - 200 * (correct + misses.length)),
    score: round.score + (100 + bonus) * Math.min(5, combo),
    over: misses.length === LIVES,
    last: { lane: round.lanes.indexOf(problem.answer), right, at },
  };
  // A throttled timer may span several drops. Catch up at most three lives.
  return expired ? advanceRound(next, now, rng) : next;
}

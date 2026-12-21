import { describe, expect, it } from "vitest";
import { seeded } from "../seeded";
import { AGENTS, AGENT_IDS } from "../table/agents";
import { parseCards } from "../table/cards";
import {
  advance,
  applyAction,
  startHand,
} from "./poker";
import { decidePoker, estimateEquity } from "./pokerAi";

const players = (...stacks: number[]) =>
  stacks.map((stack, index) => ({ id: `p${index}`, stack }));

const hand = (stacks: number[], button = -1, seed = 1) =>
  startHand(players(...stacks), button, 5, 10, seeded(seed));

describe("whole hands", () => {
  it("never loses a chip or makes an illegal move, across every personality", () => {
    const random = seeded(99);
    const ids = AGENT_IDS;
    for (let run = 0; run < 400; run++) {
      const count = 2 + Math.floor(random() * 5);
      const stacks = Array.from({ length: count }, () =>
        1 + Math.floor(random() * 800),
      );
      const total = stacks.reduce((sum, value) => sum + value, 0);
      let state = startHand(players(...stacks), run % count, 5, 10, random);
      let guard = 0;
      while (state.street !== "done") {
        expect(guard++).toBeLessThan(200);
        if (state.toAct < 0) {
          state = advance(state);
          continue;
        }
        const seatNow = state.seats[state.toAct]!;
        const agent = AGENTS[ids[state.toAct % ids.length]!];
        const opponents = state.seats.filter(
          (item, index) => index !== state.toAct && !item.out && !item.folded,
        ).length;
        const equity = estimateEquity(seatNow.hole, state.board, opponents, 8, random);
        const { action } = decidePoker(
          state,
          agent.poker,
          { noise: 0.1 },
          equity,
          random(),
          random,
        );
        state = applyAction(state, action);
      }
      const after = state.seats.reduce((sum, item) => sum + item.stack, 0);
      expect(after).toBe(total);
      const net = Object.values(state.result!.net).reduce((sum, value) => sum + value, 0);
      expect(net).toBe(0);
      for (const item of state.seats) {
        expect(item.stack).toBeGreaterThanOrEqual(0);
      }
    }
  });

  it("repeats exactly from a seed", () => {
    const play = () => {
      const random = seeded(5);
      let state = startHand(players(500, 500, 500), -1, 5, 10, random);
      const trail: string[] = [];
      while (state.street !== "done") {
        if (state.toAct < 0) {
          state = advance(state);
          continue;
        }
        const seatNow = state.seats[state.toAct]!;
        const equity = estimateEquity(seatNow.hole, state.board, 2, 50, random);
        const { action } = decidePoker(state, AGENTS.grok.poker, { noise: 0 }, equity, 0, random);
        trail.push(JSON.stringify(action));
        state = applyAction(state, action);
      }
      return { trail, stacks: state.seats.map((item) => item.stack), board: state.board };
    };
    expect(play()).toEqual(play());
  });
});

describe("equity", () => {
  it("reads strong and weak hands sensibly", () => {
    const random = seeded(3);
    const aces = estimateEquity(parseCards("As Ad"), [], 1, 800, random);
    const rags = estimateEquity(parseCards("7c 2d"), [], 1, 800, random);
    expect(aces).toBeGreaterThan(0.78);
    expect(rags).toBeLessThan(0.42);
    const nuts = estimateEquity(parseCards("As Ks"), parseCards("Qs Js Ts 2d 3c"), 3, 100, random);
    expect(nuts).toBe(1);
  });

  it("Codex plays pot odds exactly", () => {
    const random = seeded(4);
    const state = hand([1000, 1000, 1000]);
    const raised = applyAction(state, { type: "raise", to: 500 });
    // 495 more to win 515+495: needs about 49%.
    const noRaise = { ...AGENTS.codex.poker, bluff: 0, aggression: 0 };
    const fold = decidePoker(raised, noRaise, { noise: 0 }, 0.3, 0, random);
    expect(fold.action.type).toBe("fold");
    const call = decidePoker(raised, noRaise, { noise: 0 }, 0.55, 0, () => 0.99);
    expect(call.action.type).toBe("call");
  });
});

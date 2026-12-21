import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import {
  AGENTS, POKER_STAKES, fillSeats, pickLine,
  type AgentId, type ChatterEvent, type TableMode,
} from "./agents";
import {
  blindsForHand, finishedStacks, gameOver, nextHandPlayers, startGame,
} from "./match";
import {
  advance, applyAction, legalActions, startHand, type PokerAction, type PokerState,
} from "./poker";
import { decidePoker, equityRuns } from "./pokerAi";
import { seeded } from "./seeded";
import {
  BUMP_TOKENS, MAX_AGENTS, loadSession, saveSession, updateBankroll, type PokerSession, type Table,
} from "./tokens";

const EQUITY_RUNS = 300;
const STREET_MS = 700;

// Play can stay mounted behind the dock. Both views use one table until the
// last one closes, at which point only an unfinished hand survives in storage.
const listeners = new Set<() => void>();
let liveSession: PokerSession | null = null;

function subscribe(listener: () => void)
{
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (!listeners.size) {
      liveSession = null;
    }
  };
}

function getSession()
{
  return liveSession ??= loadSession();
}

function setSession(session: PokerSession)
{
  liveSession = session;
  saveSession(session);
  for (const notify of listeners) {
    notify();
  }
}

function randomStreams()
{
  // Talk and simulations must never affect the cards dealt.
  const seed = Math.floor(Math.random() * 2 ** 31);
  return { deal: seeded(seed + 11), talk: seeded(seed + 23), ai: seeded(seed + 37) };
}

function useChatter(random: () => number)
{
  const [line, setLine] = useState<{ id: AgentId; text: string } | null>(null);
  const last = useRef<Partial<Record<AgentId, string>>>({});
  const say = useCallback((id: AgentId, event: ChatterEvent, chance = 1) => {
    if (chance < 1 && random() > chance) {
      return;
    }
    const text = pickLine(AGENTS[id], event, random, last.current[id]);
    last.current[id] = text;
    setLine({ id, text });
  }, [random]);

  useEffect(() => {
    if (line) {
      const timer = setTimeout(() => setLine(null), 2800);
      return () => clearTimeout(timer);
    }
  }, [line]);

  return { line, setLine, say };
}

export function usePoker(active: boolean)
{
  const [random] = useState(randomStreams);
  const { line, setLine, say } = useChatter(random.talk);
  const { bankroll, table } = useSyncExternalStore(subscribe, getSession);
  const tilt = useRef(new Map<AgentId, number>());
  const bluffs = useRef(new Set<AgentId>());
  const running = table?.game.result === "playing";

  // Persist a recovered balance even if the player never deals again.
  useLayoutEffect(() => {
    saveSession(getSession());
  }, []);

  function deal(mode: TableMode, picked: AgentId[])
  {
    if (!active || (table && table.hand.street !== "done")) {
      return;
    }
    const stakes = POKER_STAKES[mode];
    if (!running && bankroll.tokens < stakes.big) {
      return;
    }
    const ids = running ? table.ids : fillSeats(picked, 2).slice(0, MAX_AGENTS);
    const game = running ? table.game : startGame(bankroll.tokens, ids.length, stakes);
    const hands = game.hands + 1;
    const blinds = blindsForHand(hands, game.stakes);
    const players = nextHandPlayers("you", ids, game.stacks);
    const hand = startHand(players, running ? table.hand.button : -1, blinds.small, blinds.big, random.deal);
    if (!running) {
      tilt.current.clear();
    }
    bluffs.current.clear();
    setLine(null);
    setSession({
      bankroll: updateBankroll(bankroll, hand.seats[0].stack - players[0].stack),
      table: { ids, mode: running ? table.mode : mode, game: { ...game, hands }, hand },
    });
  }

  // Charge each bet as it happens. The final step includes the payout, even
  // when the hand ended by folding without a showdown.
  const commit = useCallback((current: Table, hand: PokerState) => {
    const { ids, game } = current;
    const delta = hand.seats[0].stack - current.hand.seats[0].stack;
    const { result, bigBlind } = hand;
    const nextBankroll = updateBankroll(bankroll, delta, result, ids);
    if (!result) {
      setSession({ bankroll: nextBankroll, table: { ...current, hand } });
      return;
    }

    ids.forEach((id, offset) => {
      const index = offset + 1;
      const net = result.net[index];
      const was = tilt.current.get(id) ?? 0;
      tilt.current.set(id, net < -20 * bigBlind ? Math.min(1, was + 0.4) : was * 0.8);
      const seat = hand.seats[index];
      if (seat.out) {
        return;
      }
      if (bluffs.current.has(id) && (id === "claude" || result.shown[index] !== undefined)) {
        say(id, "bluffCaught");
      } else if (seat.stack === 0) {
        say(id, "bust");
      } else if (net > 0) {
        say(id, "win", 0.8);
      } else if (net < -5 * bigBlind) {
        say(id, "lose", 0.7);
      }
    });
    const stacks = finishedStacks(hand.seats);
    const end = gameOver(stacks);
    setSession({
      bankroll: nextBankroll,
      table: {
        ...current, hand,
        game: { ...game, stacks, result: !end.over ? "playing" : end.winner === "you" ? "won" : "lost" },
      },
    });
  }, [bankroll, say]);

  // Only one pending timer per turn, including while slicing the simulation.
  // Cancel it before paint when the dock hides or switches games.
  useLayoutEffect(() => {
    if (!active || !table || table.hand.street === "done") {
      return;
    }
    const { hand, game, ids } = table;
    const { toAct, seats, board } = hand;
    if (toAct < 0) {
      const timer = setTimeout(() => commit(table, advance(hand)), STREET_MS);
      return () => clearTimeout(timer);
    }
    if (toAct === 0) {
      return;
    }

    const id = ids[toAct - 1];
    const opponents = seats.filter((seat, i) => i !== toAct && !seat.out && !seat.folded).length;
    const delay = (400 + random.ai() * 1000) * (seats[0].folded ? 0.4 : 1);
    const started = performance.now();
    const walk = equityRuns(seats[toAct].hole, board, opponents, EQUITY_RUNS, random.ai);
    if (!seats[0].folded) {
      say(id, "thinking", 0.15);
    }

    function decide(equity: number)
    {
      const { action, bluffing } = decidePoker(
        hand, AGENTS[id].poker, game.stakes, equity, tilt.current.get(id) ?? 0, random.ai,
      );
      if (bluffing) {
        bluffs.current.add(id);
      }
      if (action.type === "raise") {
        const allIn = action.to === legalActions(hand).maxRaiseTo;
        say(id, allIn ? "allIn" : "raise", allIn ? 1 : 0.8);
      } else {
        say(id, action.type, action.type === "check" ? 0.3 : 0.6);
      }
      commit(table!, applyAction(hand, action));
    }

    function pump()
    {
      const step = walk.next();
      if (step.done) {
        const left = Math.max(0, delay - (performance.now() - started));
        timer = setTimeout(() => decide(step.value), left);
      } else {
        timer = setTimeout(pump, 0);
      }
    }
    let timer = setTimeout(pump, 0);
    return () => clearTimeout(timer);
  }, [active, table, random, commit, say]);

  function play(action: PokerAction)
  {
    if (active && table?.hand.toAct === 0) {
      commit(table, applyAction(table.hand, action));
    }
  }

  function leave()
  {
    if (active && table?.hand.street === "done") {
      setSession({ bankroll, table: running ? { ...table, game: { ...table.game, result: "left" } } : null });
    }
  }

  function refill()
  {
    if (active && !running) {
      setSession({ table, bankroll: updateBankroll(bankroll, BUMP_TOKENS) });
    }
  }

  return { table, bankroll, line, running, deal, play, leave, refill };
}

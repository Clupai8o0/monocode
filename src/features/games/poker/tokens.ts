import { AGENT_IDS, POKER_STAKES, type AgentId, type TableMode } from "./agents";
import type { PokerGame } from "./match";
import type { PokerResult, PokerState } from "./poker";

/** Tokens are play money. Only the chips you put in the pot leave your balance. */
const PREFIX = "monocode.games.poker.";
export const START_TOKENS = 10_000;
export const BUMP_TOKENS = 5_000;
export const MAX_AGENTS = 5;

export type Bankroll = {
  tokens: number;
  peak: number;
  rivals: Partial<Record<AgentId, number>>;
};

function read(key: string): unknown
{
  try {
    return JSON.parse(localStorage.getItem(PREFIX + key) ?? "null");
  } catch {
    return null;
  }
}

export type Table = { ids: AgentId[]; mode: TableMode; game: PokerGame; hand: PokerState };
export type PokerSession = { bankroll: Bankroll; table: Table | null };
type Saved = {
  bankroll: Bankroll & { beforeHand?: number; table?: Table };
  recovery: Bankroll;
  seats: AgentId[];
};

export function save<K extends keyof Saved>(key: K, value: Saved[K])
{
  try {
    localStorage.setItem(PREFIX + key, JSON.stringify(value));
    if (key === "bankroll" && !("table" in value)) {
      localStorage.removeItem(PREFIX + "recovery");
    }
  } catch {
    // Keep playing in memory if storage is full or disabled.
  }
}

export function recalledSeats(): AgentId[] | null
{
  const ids = read("seats");
  if (!Array.isArray(ids)) {
    return null;
  }
  const known = ids.filter((id): id is AgentId => AGENT_IDS.includes(id));
  return known.length || !ids.length ? [...new Set(known)] : null;
}

function chips(value: unknown): value is number
{
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

export function loadBankroll(data = read("bankroll") as Partial<Bankroll> | null): Bankroll
{
  const tokens = data?.tokens;
  if (!chips(tokens)) {
    return { tokens: START_TOKENS, peak: START_TOKENS, rivals: {} };
  }
  const rivals: Bankroll["rivals"] = {};
  for (const id of AGENT_IDS) {
    const net = data?.rivals?.[id];
    if (typeof net === "number" && Number.isSafeInteger(net)) {
      rivals[id] = net;
    }
  }
  const best = data?.peak;
  const peak = typeof best === "number" && Number.isSafeInteger(best) ? Math.max(best, tokens) : tokens;
  return { tokens, peak, rivals };
}

function playable({ ids, game, hand, mode }: Table, committed: number)
{
  if (!Array.isArray(ids) || ids.length < 2 || ids.length > MAX_AGENTS ||
      new Set(ids).size !== ids.length || !ids.every(id => AGENT_IDS.includes(id))) {
    return false;
  }
  if (!Object.keys(POKER_STAKES).includes(mode) || game?.result !== "playing" ||
      !chips(game.hands) || !game.hands || !chips(game.buyIn) ||
      !Array.isArray(game.stacks) || game.stacks.length !== ids.length + 1) {
    return false;
  }
  const stakes = POKER_STAKES[mode];
  if (game.stakes?.big !== stakes.big || game.stakes.small !== stakes.small || game.stakes.noise !== stakes.noise) {
    return false;
  }
  if (hand?.result !== null || typeof hand.street !== "string" ||
      !Array.isArray(hand.seats) || hand.seats.length !== game.stacks.length ||
      !Array.isArray(hand.board) || !Array.isArray(hand.deck) ||
      !chips(hand.currentBet) || !chips(hand.minRaise) || !chips(hand.smallBlind) || !chips(hand.bigBlind) ||
      !chips(hand.button) || hand.button >= hand.seats.length) {
    return false;
  }
  const { seats, board, deck, street, toAct } = hand;
  const boardSize = { preflop: 0, flop: 3, turn: 4, river: 5, done: -1 }[street];
  if (board.length !== boardSize || seats[0]?.total !== committed) {
    return false;
  }
  for (const [i, seat] of seats.entries()) {
    if (seat?.id !== (i ? ids[i - 1] : "you") ||
        !chips(seat.stack) || !chips(seat.total) || seat.stack + seat.total !== game.stacks[i] ||
        !chips(seat.bet) || seat.bet > seat.total || !(seat.actedAt === null || chips(seat.actedAt)) ||
        typeof seat.acted !== "boolean" || typeof seat.folded !== "boolean" ||
        seat.out !== (game.stacks[i] === 0) || seat.allIn !== (!seat.out && seat.stack === 0) ||
        !Array.isArray(seat.hole) || seat.hole.length !== (seat.out ? 0 : 2)) {
      return false;
    }
  }
  const live = seats.filter(seat => !seat.out && !seat.folded);
  if (live.length < 2 || (toAct !== -1 && (!chips(toAct) || !live.includes(seats[toAct]) || seats[toAct].allIn))) {
    return false;
  }
  const cards = [...board, ...deck, ...seats.flatMap(seat => seat.hole)];
  const burned = boardSize ? boardSize - 2 : 0;
  return cards.length === 52 - burned && new Set(cards).size === cards.length &&
    cards.every(card => Number.isInteger(card) && card >= 8 && card < 60);
}

export function loadSession(): PokerSession
{
  const data = read("bankroll") as Partial<Saved["bankroll"]> | null;
  if (!data || !chips(data.tokens)) {
    // Even a completely unreadable hand record still has its pre-deal balance.
    return { bankroll: loadBankroll(read("recovery") as Bankroll | null), table: null };
  }
  const bankroll = loadBankroll(data);
  const { table, beforeHand } = data;
  if (!table && beforeHand === undefined) {
    return { bankroll, table: null };
  }
  if (table && chips(beforeHand) && playable(table, beforeHand - bankroll.tokens)) {
    return { bankroll, table };
  }
  // Restore an absolute balance so repeated reads (including Strict Mode) can't add twice.
  const recovery = read("recovery") as Partial<Bankroll> | null;
  if (recovery && chips(recovery.tokens) && chips(recovery.peak) &&
      recovery.tokens >= bankroll.tokens && recovery.tokens <= recovery.peak) {
    return { bankroll: loadBankroll(recovery), table: null };
  }
  if (chips(beforeHand) && beforeHand >= bankroll.tokens && beforeHand <= bankroll.peak) {
    return { bankroll: { ...bankroll, tokens: beforeHand }, table: null };
  }
  return { bankroll, table: null };
}

export function saveSession({ bankroll, table }: PokerSession)
{
  if (!table || table.hand.street === "done") {
    save("bankroll", bankroll);
    return;
  }
  const beforeHand = bankroll.tokens + table.hand.seats[0].total;
  save("recovery", { ...bankroll, tokens: beforeHand });
  // The debit and hand are one write. A stale recovery alone can't reopen a settled hand.
  save("bankroll", { ...bankroll, beforeHand, table });
}

export function updateBankroll(
  before: Bankroll,
  delta: number,
  result?: PokerResult | null,
  ids: readonly AgentId[] = [],
): Bankroll {
  if (!delta && !result) {
    return before;
  }
  const tokens = Math.max(0, before.tokens + delta);
  const rivals = { ...before.rivals };
  if (result) {
    const others = Object.fromEntries(ids.map((id, index) => [id, result.net[index + 1]]));
    const shares = rivalShares(result.net[0], others);
    for (const id of ids) {
      if (shares[id]) {
        rivals[id] = (rivals[id] ?? 0) + shares[id];
      }
    }
  }
  return { tokens, peak: Math.max(before.peak, tokens), rivals };
}

/** 950, 12.4k, 3k. */
export function formatTokens(value: number) {
  const size = Math.abs(value);
  if (size < 1000) {
    return String(Math.round(value));
  }
  const thousands = (Math.round(size / 100) / 10).toString();
  return `${value < 0 ? "-" : ""}${thousands}k`;
}

export function rivalLine(name: string, net: number) {
  if (net === 0) {
    return `even with ${name}`;
  }
  return net > 0
    ? `you're up ${formatTokens(net)} on ${name}`
    : `you're down ${formatTokens(-net)} to ${name}`;
}

/**
 * Who your result for a hand came from, or went to. If you won, the losers paid
 * in proportion to what they lost; if you lost, the winners took it the same way.
 */
export function rivalShares(mine: number, others: Record<string, number>) {
  const shares: Record<string, number> = {};
  if (mine === 0) {
    return shares;
  }
  const side = Object.entries(others).filter(([, net]) =>
    mine > 0 ? net < 0 : net > 0,
  );
  const total = side.reduce((sum, [, net]) => sum + Math.abs(net), 0);
  if (total === 0) {
    return shares;
  }
  // Whole tokens that add up exactly: the first in line takes what rounding left.
  const size = Math.abs(mine);
  let left = size;
  for (const [id, net] of side) {
    const share = Math.floor((size * Math.abs(net)) / total);
    shares[id] = share;
    left -= share;
  }
  const first = side[0]![0];
  shares[first]! += left;
  for (const [id] of side) {
    shares[id] = Math.sign(mine) * shares[id]!;
  }
  return shares;
}

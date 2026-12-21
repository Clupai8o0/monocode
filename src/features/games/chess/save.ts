import { readSave, save } from "../table/kit";
import { AGENT_IDS, type AgentId } from "../table/agents";
import { BLACK, Position, WHITE, moveName, type Side } from "./chess";
import { findMove } from "./chessAi";

export type Ending = { result: "win" | "loss" | "draw"; words: string };
export type Rivals = Partial<Record<AgentId, { wins: number; losses: number; draws: number }>>;

type Match = {
  playing: AgentId;
  opponent: AgentId;
  you: Side;
  ending: Ending | null;
  offer: boolean;
  lastOffer: number;
  lastScore: number;
  rivals: Rivals;
};

const KEY = "monocode.games.chess.match";

export function saveMatch(position: Position, match: Match) {
  save(KEY, { ...match, moves: position.history.map(item => moveName(item.move)) });
}

// Replay instead of saving just the final FEN. Threefold draws need all the keys.
export function loadMatch(fen: string | undefined) {
  const saved = readSave<Match & { moves: string[] }>(KEY);
  if (!saved || !AGENT_IDS.includes(saved.playing) || !AGENT_IDS.includes(saved.opponent) ||
      (saved.you !== WHITE && saved.you !== BLACK) || !Array.isArray(saved.moves) ||
      !Number.isFinite(saved.lastScore) || !Number.isInteger(saved.lastOffer) ||
      typeof saved.offer !== "boolean" || !saved.rivals ||
      (saved.ending !== null && typeof saved.ending?.words !== "string")) {
    return null;
  }
  const rivals: Rivals = {};
  for (const id of AGENT_IDS) {
    const record = saved.rivals[id];
    if (record && [record.wins, record.losses, record.draws].every(n => Number.isSafeInteger(n) && n >= 0)) {
      rivals[id] = record;
    }
  }
  const position = new Position(fen);
  for (const name of saved.moves) {
    const move = findMove(position, name);
    if (!move) {
      return null;
    }
    position.make(move);
  }
  return { ...saved, position, rivals };
}

export function tally(rivals: Rivals, id: AgentId, result: Ending["result"]): Rivals {
  const record = { wins: 0, losses: 0, draws: 0, ...rivals[id] };
  record[result === "win" ? "wins" : result === "loss" ? "losses" : "draws"]++;
  return { ...rivals, [id]: record };
}

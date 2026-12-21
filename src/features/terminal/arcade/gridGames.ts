import { GRID_CATALOG, type GridGameMeta } from "../../games/arcade/catalog";
import type { GridArcade } from "./gridArcade";

/** How long an idle board stays up before the slider moves on. */
export const SLIDE_HOLD_MS = 16_000;

type ArcadeFactory = () => GridArcade;
const LOADERS: Record<GridGameMeta["id"], () => Promise<ArcadeFactory>> = {
  pacman: () => import("./pacmanArcade").then((m) => m.createPacmanArcade),
  blocks: () => import("../../games/arcade/blocksArcade").then((m) => m.createBlocksArcade),
  runner: () => import("../../games/arcade/runnerArcade").then((m) => m.createRunnerArcade),
  stack: () => import("../../games/arcade/stackArcade").then((m) => m.createStackArcade),
};

export function loadGridGame(id: GridGameMeta["id"]) {
  return LOADERS[id]();
}

export type GridGame = GridGameMeta & { load: () => Promise<ArcadeFactory> };

export const GRID_GAMES: readonly GridGame[] = GRID_CATALOG.map((game) => ({
  ...game,
  load: () => loadGridGame(game.id),
}));

/**
 * Next stop on the idle slider. Walks to the end and back so a wrap never
 * has to jump the track the long way around.
 */
export function stepSlider(
  index: number,
  dir: 1 | -1,
  count: number,
): { index: number; dir: 1 | -1 } {
  if (count <= 1) return { index: 0, dir: 1 };
  const next = index + dir;
  if (next >= count) return { index: count - 2, dir: -1 };
  if (next < 0) return { index: 1, dir: 1 };
  return { index: next, dir };
}

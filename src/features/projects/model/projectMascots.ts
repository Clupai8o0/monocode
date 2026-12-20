/**
 * 8×8 pixel mascots used in place of a project's color dot.
 * '#' paints the project color, '.' stays transparent so the surface shows
 * through — eyes and gaps are holes, like the arcade sprites they borrow from.
 *
 * Each mascot has two frames: `rest`, and `talk` swapped in on a loop while the
 * project has a turn in flight — mouths chew, legs shuffle, flames flicker.
 */
const GRID = 8;

type MascotRows = readonly string[];

export type ProjectMascot = {
  name: string;
  rest: MascotRows;
  talk: MascotRows;
  /** SVG path data over an 8×8 viewBox, one per frame. */
  restPath: string;
  talkPath: string;
};

const REST: Record<string, MascotRows> = {
  invader: [
    "..#..#..",
    ".######.",
    "##.##.##",
    "########",
    ".######.",
    ".#.##.#.",
    "#.#..#.#",
    "........",
  ],
  ghost: [
    "..####..",
    ".######.",
    "##.##.##",
    "########",
    "########",
    "########",
    "########",
    "#.##.##.",
  ],
  robot: [
    "...#....",
    ".######.",
    ".#.##.#.",
    ".######.",
    ".#....#.",
    ".######.",
    "..#..#..",
    "........",
  ],
  cat: [
    ".#....#.",
    ".##..##.",
    "########",
    "#.####.#",
    "########",
    "###..###",
    ".######.",
    "..#..#..",
  ],
  skull: [
    ".######.",
    "########",
    "##.##.##",
    "########",
    ".##..##.",
    ".######.",
    ".#.##.#.",
    "........",
  ],
  crab: [
    "#......#",
    ".#....#.",
    ".######.",
    "##.##.##",
    "########",
    "#.####.#",
    "#......#",
    "........",
  ],
  mushroom: [
    "..####..",
    ".######.",
    "########",
    "##.##.##",
    "########",
    "...##...",
    "...##...",
    "..####..",
  ],
  rocket: [
    "...##...",
    "..####..",
    "..#..#..",
    "..####..",
    ".######.",
    ".######.",
    "##....##",
    "..####..",
  ],
  dino: [
    "...#####",
    "...##.##",
    "...#####",
    ".#######",
    "########",
    "#####...",
    ".##.##..",
    "..#..#..",
  ],
  frog: [
    "........",
    "##....##",
    "#.####.#",
    "########",
    "########",
    ".######.",
    "##....##",
    "........",
  ],
};

const TALK: Record<string, MascotRows> = {
  invader: [
    "..#..#..",
    ".######.",
    "##.##.##",
    "########",
    ".######.",
    "#.####.#",
    ".#....#.",
    "#......#",
  ],
  ghost: [
    "..####..",
    ".######.",
    "#.##.###",
    "########",
    "########",
    "########",
    "########",
    ".##.##.#",
  ],
  robot: [
    "....#...",
    ".######.",
    ".#.##.#.",
    ".######.",
    ".##..##.",
    ".######.",
    ".#....#.",
    "........",
  ],
  cat: [
    ".#....#.",
    ".##..##.",
    "########",
    "#.####.#",
    "########",
    "########",
    ".######.",
    ".#....#.",
  ],
  skull: [
    ".######.",
    "########",
    "##.##.##",
    "########",
    ".##..##.",
    ".######.",
    ".#....#.",
    "..####..",
  ],
  crab: [
    "#......#",
    "##....##",
    ".######.",
    "##.##.##",
    "########",
    ".######.",
    "#.#..#.#",
    "........",
  ],
  mushroom: [
    "........",
    "..####..",
    ".######.",
    "########",
    "##.##.##",
    "...##...",
    "...##...",
    "..####..",
  ],
  rocket: [
    "...##...",
    "..####..",
    "..#..#..",
    "..####..",
    ".######.",
    ".######.",
    "##....##",
    "...##...",
  ],
  dino: [
    "...#####",
    "...##.##",
    "...#####",
    ".#######",
    "########",
    "#####...",
    "..##.##.",
    "..#...#.",
  ],
  frog: [
    "##....##",
    "#.####.#",
    "########",
    "########",
    ".######.",
    "##....##",
    "#......#",
    "........",
  ],
};

/**
 * Sprites for what a Mono does: tools and signs rather than creatures. They
 * are picked by name only. Keeping them out of `PROJECT_MASCOTS` keeps every
 * project's default, which is a hash into that list, where it was.
 */
const JOB_REST: Record<string, MascotRows> = {
  hammer: [
    "########",
    "##.##.##",
    "########",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
  ],
  broom: [
    "...##...",
    "...##...",
    "...##...",
    ".######.",
    ".#.##.#.",
    "########",
    "########",
    "#.#..#.#",
  ],
  cap: [
    "..####..",
    "########",
    ".#######",
    ".#.##.##",
    ".######.",
    ".######.",
    "..####..",
    "........",
  ],
  branch: [
    "###..###",
    "#.#..#.#",
    "###..###",
    ".#....#.",
    ".######.",
    ".##.....",
    "####....",
    "####....",
  ],
  lens: [
    ".#####..",
    "#######.",
    "##.#.##.",
    "#######.",
    "#######.",
    ".######.",
    ".....###",
    "......##",
  ],
  gear: [
    ".#.##.#.",
    "########",
    ".######.",
    "##.##.##",
    "########",
    ".######.",
    "########",
    ".#.##.#.",
  ],
  palette: [
    "..####..",
    ".######.",
    "########",
    "##.##.##",
    "########",
    "#####..#",
    ".####.##",
    "..#####.",
  ],
  battery: [
    "...##...",
    ".######.",
    ".######.",
    ".#.##.#.",
    ".######.",
    ".######.",
    ".######.",
    ".######.",
  ],
};

const JOB_TALK: Record<string, MascotRows> = {
  hammer: [
    "........",
    "########",
    "##.##.##",
    "########",
    "...##...",
    "...##...",
    "...##...",
    "...##...",
  ],
  broom: [
    "...##...",
    "...##...",
    "...##...",
    ".######.",
    ".#.##.#.",
    "########",
    "########",
    ".#.##.#.",
  ],
  cap: [
    "..####..",
    "########",
    ".#######",
    ".#.##.##",
    ".#######",
    ".######.",
    "..####..",
    "........",
  ],
  branch: [
    "###..###",
    "#.#..#.#",
    "###..###",
    ".#....#.",
    ".######.",
    "......#.",
    "....####",
    "....####",
  ],
  lens: [
    ".#####..",
    "#######.",
    "#.#.###.",
    "#######.",
    "#######.",
    ".######.",
    ".....###",
    "......##",
  ],
  gear: [
    "#.####.#",
    ".######.",
    "########",
    "##.##.##",
    "########",
    "########",
    ".######.",
    "#.####.#",
  ],
  palette: [
    "..####..",
    ".######.",
    "########",
    "#.##.###",
    "########",
    "#####..#",
    ".####.##",
    "..#####.",
  ],
  battery: [
    "...##...",
    ".######.",
    ".######.",
    ".######.",
    ".#.##.#.",
    ".######.",
    ".######.",
    ".######.",
  ],
};

/** Merges each row's filled runs into one rect so the path stays short. */
export function mascotPath(rows: MascotRows): string {
  let path = "";
  rows.forEach((row, y) => {
    let x = 0;
    while (x < row.length) {
      if (row[x] !== "#") {
        x += 1;
        continue;
      }
      let run = 1;
      while (row[x + run] === "#") run += 1;
      path += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  });
  return path;
}

function sprites(
  rest: Record<string, MascotRows>,
  talk: Record<string, MascotRows>,
): ProjectMascot[] {
  return Object.entries(rest).map(([name, rows]) => ({
    name,
    rest: rows,
    talk: talk[name],
    restPath: mascotPath(rows),
    talkPath: mascotPath(talk[name]),
  }));
}

export const PROJECT_MASCOTS: readonly ProjectMascot[] = sprites(REST, TALK);

/** Every sprite a Mono can wear: the creatures, then the job signs. */
export const MONO_MASCOTS: readonly ProjectMascot[] = [
  ...PROJECT_MASCOTS,
  ...sprites(JOB_REST, JOB_TALK),
];

/** Names saved before their sprite existed, when they all drew as the ghost. */
const DRAWN_AS = new Map([
  ["anvil", "hammer"],
  ["belt", "cap"],
  ["beret", "palette"],
  ["owl", "lens"],
]);

/** The sprite saved under this name, if there is one. */
export function findMascot(name: string): ProjectMascot | undefined {
  const drawn = DRAWN_AS.get(name) ?? name;
  return MONO_MASCOTS.find((mascot) => mascot.name === drawn);
}

export const MASCOT_GRID = GRID;

/** Stable per-project pick — a different mix than the color hash so a project's
 *  mascot and color vary independently. An explicit `name` wins; an unknown one
 *  falls back to the hash. */
export function projectMascot(
  project: string,
  name?: string | null,
): ProjectMascot {
  const chosen = name ? findMascot(name) : undefined;
  if (chosen) return chosen;

  let hash = 0;
  for (let i = 0; i < project.length; i++) {
    hash = (hash * 131 + project.charCodeAt(i)) >>> 0;
  }
  return PROJECT_MASCOTS[hash % PROJECT_MASCOTS.length];
}

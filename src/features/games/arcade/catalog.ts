/** Plain metadata in slider order. Reading a label never imports a game. */
export const GRID_CATALOG = [
  {
    id: "pacman",
    label: "Pac-man",
    playLabel: "Pac-man. Arrow keys or WASD to move. Escape to release.",
    idleDim: 0.2,
    lives: true,
    hint: "Arrows or WASD to move",
    hasAction: false,
  },
  {
    id: "blocks",
    label: "Blocks",
    playLabel: "Blocks. Left and right move, up rotates, down drops, Space hard drops. Escape to release.",
    idleDim: 0.5,
    lives: false,
    hint: "← → move · ↑ rotate · ↓ drop · Space hard drop",
    hasAction: true,
  },
  {
    id: "runner",
    label: "Runner",
    playLabel: "Agent run. Space or up to jump, hold to jump higher. Escape to release.",
    idleDim: 0.55,
    lives: false,
    hint: "Space or ↑ to jump · Hold to jump higher",
    hasAction: true,
  },
  {
    id: "stack",
    label: "Stack",
    playLabel: "Stack tower. Space or down drops the block. Line it up to keep its width. Escape to release.",
    idleDim: 0.5,
    lives: false,
    hint: "Space or ↓ to drop · Line up the edges",
    hasAction: true,
  },
] as const;

export type GridGameMeta = (typeof GRID_CATALOG)[number];

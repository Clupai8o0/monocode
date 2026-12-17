import "./art.css";

export type SpriteName =
  | "a"
  | "b"
  | "c"
  | "d"
  | "e"
  | "tower"
  | "bolt"
  | "snake"
  | "grid";

const sprites: Record<SpriteName, string[]> = {
  a: ["..XXXX..", ".XXXXXX.", "XX.XX.XX", "XXXXXXXX", "XXXXXXXX", "X.XXXX.X", "X.X..X.X", "...XX..."],
  b: ["...XX...", "..XXXX..", ".XXXXXX.", "XX.XX.XX", "XXXXXXXX", "..X..X..", ".X.XX.X.", "X.X..X.X"],
  c: [".XXXXXX.", "XXXXXXXX", "X..XX..X", "XXXXXXXX", "XXXXXXXX", "XXXXXXXX", "X.XX.XX.", "........"],
  d: ["X......X", ".X....X.", ".XXXXXX.", "XX.XX.XX", "XXXXXXXX", "X.XXXX.X", "X.X..X.X", "...XX..."],
  e: ["...XX...", "...XX...", "..XXXX..", ".XXXXXX.", "XX.XX.XX", "XXXXXXXX", ".X....X.", "X......X"],
  tower: ["...XX...", "..XXXX..", "..X..X..", "..XXXX..", ".XXXXXX.", ".X.XX.X.", ".XXXXXX.", "XXXXXXXX"],
  bolt: ["....XX..", "...XX...", "..XX....", ".XXXXXX.", "....XX..", "...XX...", "..XX....", ".X......"],
  snake: ["........", ".XXXX...", ".X......", ".XXXX...", "....X...", "XXXXX..O", "........", "........"],
  grid: ["XXX.XXX.", "X.X.X.X.", "XXX.XXX.", "........", "XXX.XXX.", "X.X.X.X.", "XXX.XXX.", "........"],
};

/** An 8x8 pixel sprite as crisp SVG, `px` screen pixels per cell. */
export function PixelSprite({ name, color, px = 3, className }: {
  name: SpriteName;
  color: string;
  px?: number;
  className?: string;
}) {
  return (
    <svg
      aria-hidden="true"
      className={`learn-pixel ${className ?? ""}`}
      width={8 * px}
      height={8 * px}
      viewBox="0 0 8 8"
      shapeRendering="crispEdges"
    >
      {sprites[name].map((row, y) => [...row].map((cell, x) => cell !== "." && (
        <rect key={x} x={x} y={y} width="1" height="1" fill={cell === "O" ? "#f43f5e" : color} />
      )))}
    </svg>
  );
}

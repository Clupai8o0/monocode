type Palette = Record<string, string>;

// Group cells by paint so the room and the mascot need only a few SVG paths.
function tile(paths: Map<string, string>, color: string, x: number, y: number, w = 1, h = 1)
{
  paths.set(color, (paths.get(color) ?? "") + `M${x} ${y}h${w}v${h}h-${w}Z`);
}

function shade(hex: string)
{
  const rgb = parseInt(hex.slice(1), 16);
  const dim = (channel: number) => Math.round(channel * 0.68);
  return `rgb(${dim(rgb >> 16)},${dim((rgb >> 8) & 255)},${dim(rgb & 255)})`;
}

/** Raised art has a shadow behind each tile and highlights on exposed edges. */
export function PixelArt({ rows, palette, x, y, raised = false }: {
  rows: string[];
  palette: Palette;
  x: number;
  y: number;
  raised?: boolean;
})
{
  const shadows = new Map<string, string>();
  const cells = new Map<string, string>();
  const edges = new Map<string, string>();
  rows.forEach((row, j) => {
    [...row].forEach((char, i) => {
      const color = palette[char];
      if (!color) {
        return;
      }
      tile(cells, color, i, j);
      if (raised) {
        tile(shadows, shade(color), i + 0.14, j + 0.09);
        if (!palette[rows[j - 1]?.[i]]) {
          tile(edges, "rgba(255,255,255,.30)", i, j, 1, 0.1);
        }
        if (!palette[row[i - 1]]) {
          tile(edges, "rgba(255,255,255,.16)", i, j, 0.08, 1);
        }
      }
    });
  });
  return (
    <g transform={`translate(${x} ${y})`}>
      {[shadows, cells, edges].map((layer) =>
        Array.from(layer, ([fill, d]) => <path key={fill} fill={fill} d={d} />),
      )}
    </g>
  );
}

import { memo } from "react";
import type { Hat } from "../../model/types";
import { BLUE, CX, HEAD_TOP, INK, RX, RY, type Face } from "./face";
import { PixelArt } from "./PixelArt";

const HAT_PAL = {
  w: "#f3f1ec", W: "#d8d4cc", r: "#e5484d", R: "#b8363b",
  y: "#e8c547", Y: "#c9a52f", o: "#f08a3c", O: "#d9692a",
  s: "#8a6748", p: "#ff9ecf", g: "#4f8a3c",
};

function up2(rows: string[])
{
  return rows.flatMap((row) => {
    const wide = [...row].map((c) => c + c).join("");
    return [wide, wide];
  });
}

const hats: Record<Exclude<Hat, "shades">, { x: number; rows: string[]; inset: number }> = {
  santa: { x: 10, inset: 1, rows: [
    "............ww..", "............ww..", "..........rrR...", ".........rrrR...",
    "........rrrrR...", "......rrrrrrrR..", "....rrrrrrrrrR..", "...rrrrrrrrrrrR.",
    "wwwwwwwwwwwwwwww", "WWWWWWWWWWWWWWWW",
  ] },
  beanie: { x: 11, inset: 0, rows: [
    "......ww......", "....yyyyyy....", "..yyyyyyyyyy..", ".yyyyyyyyyyyy.", "YYYYYYYYYYYYYY",
  ] },
  leaf: { x: 20, inset: 2, rows: up2(["..oo", ".ooO", "oO..", "s..."]) },
  flower: { x: 22, inset: 2, rows: up2([".p.", "pyp", ".p."]) },
  pumpkin: { x: 12, inset: 0, rows: up2(["...g..", ".oooo.", "oOooOo"]) },
};

const bodyPalette = { B: BLUE, S: "#2f7cd9", L: "#9ccdff" };

// Rasterise only when the snapped tilt or pat frame changes. Rotating the
// finished SVG would slant the grid and blur the highlight.
const Body = memo(function Body({ rx, ry, cy, tilt }: {
  rx: number;
  ry: number;
  cy: number;
  tilt: number;
})
{
  const c = Math.cos(tilt);
  const s = Math.sin(tilt);
  const rows: string[] = [];
  // Sample one extra row beneath the 36×38 viewport for the one-cell bob.
  for (let y = 0; y <= 38; y++) {
    let row = "";
    for (let x = 0; x < 36; x++) {
      const dx = x + 0.5 - CX;
      const dy = y + 0.5 - cy;
      const u = (dx * c + dy * s) / rx;
      const v = (-dx * s + dy * c) / ry;
      const r2 = u * u + v * v;
      if (r2 > 1) {
        row += ".";
      } else if (r2 > 0.72 && u * 0.55 + v * 0.85 > 0.32) {
        row += "S";
      } else if ((u + 0.52) ** 2 + (v + 0.6) ** 2 < 0.014) {
        row += "L";
      } else {
        row += "B";
      }
    }
    rows.push(row);
  }
  return <PixelArt x={0} y={0} rows={rows} palette={bodyPalette} />;
});

const mouths = {
  happy: "M-2 2h1v1h-1Z M-1 3h3v1h-3Z M2 2h1v1h-1Z",
  idle: "M-1 2h3v1h-3Z",
  think: "M0 2h1v1h-1Z M-1 3h1v1h-1Z M1 3h1v1h-1Z M0 4h1v1h-1Z",
  sad: "M-2 3h1v1h-1Z M-1 2h3v1h-3Z M2 3h1v1h-1Z",
};

export function PixelBlob({ gaze, mood, hat, petting, press }: Face)
{
  const tilt = Math.round(gaze.x * 4) * Math.PI / 180;
  const rx = RX * (1 + 0.125 * press);
  const ry = RY * (1 - 0.3125 * press);
  const cy = Math.round(HEAD_TOP + press * 3 + ry);
  const fx = CX + Math.round(gaze.x * 2) / 2 * 2.2 + Math.sin(tilt) * 4;
  const fy = cy - ry * 0.62 + Math.round(gaze.y * 2) / 2 * 1.2;
  const exL = Math.round(fx - 5);
  const exR = exL + 9;
  const ey = Math.round(fy);
  const cap = hat && hat !== "shades" ? hats[hat] : null;
  return (
    <g shapeRendering="crispEdges">
      <Body rx={rx} ry={ry} cy={cy} tilt={tilt} />
      {[exL, exR].map((ex, side) => (
        <g key={side} transform={`translate(${ex} ${ey})`} fill={INK}>
          {hat === "shades" ? (
            <>
              <rect x="-1" width="4" height="3" fill="#141414" />
              <rect x="-1" width="1" height="1" fill="#fff" opacity=".45" />
            </>
          ) : petting ? (
            <path d="M-1 0h1v1h-1Z M0 -1h2v1h-2Z M2 0h1v1h-1Z" />
          ) : (
            <>
              <rect y="1" width="2" height="1" />
              <g className="learn-pixel-eye">
                <rect width="2" height="3" />
                <rect width="1" height="1" fill="#ffffff" />
              </g>
            </>
          )}
          {mood === "happy" && (
            <rect x={ex === exL ? -2 : 1} y="4" width="3" height="1" fill="#c99be8" />
          )}
        </g>
      ))}
      <path transform={`translate(${exL + 5} ${ey})`} d={mouths[mood]} fill={INK} />
      {hat === "shades" && <rect x={exL + 3} y={ey} width="5" height="1" fill="#141414" />}
      {cap && (
        <PixelArt raised x={cap.x} y={Math.round(cy - ry) - cap.rows.length + cap.inset}
          rows={cap.rows} palette={HAT_PAL} />
      )}
    </g>
  );
}

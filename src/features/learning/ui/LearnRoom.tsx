import { memo } from "react";
import { PixelArt } from "./buddy/PixelArt";
import "./art.css";

const palette = {
  W: "#b48a64", w: "#8a6748", p: "#f3ecdc", P: "#d6caae",
  c: "#7aa7ec", r: "#e48b78", g: "#7cc79a", l: "#a6aeb8", L: "#7d858f",
};

function Tiles({ x, y, rows }: { x: number; y: number; rows: string[] })
{
  return <PixelArt x={x} y={y} rows={rows} palette={palette} raised />;
}

function Coach()
{
  return (
    <g className="learn-coach">
      <PixelArt x={0} y={0} raised palette={{ X: "#dcb983" }} rows={[
        "..XXXX..", ".XXXXXX.", "XXXXXXXX", "XXXXXXXX",
        "XXXXXXXX", "X.XXXX.X", "X.X..X.X", "...XX...",
      ]} />
      <rect x="1" y="3.4" width=".8" height=".4" fill="#e89a8a" opacity=".7" />
      <rect x="6.2" y="3.4" width=".8" height=".4" fill="#e89a8a" opacity=".7" />
      {[2, 5].map((x) => (
        <g key={x} transform={`translate(${x} 2)`}>
          <rect y=".55" width="1" height=".25" fill="#231f1c" />
          <g className="learn-coach-eyes">
            <rect width="1" height="1" fill="#231f1c" />
            <rect x=".15" y=".15" width=".3" height=".3" fill="#fff" />
          </g>
        </g>
      ))}
    </g>
  );
}

function Specks({ points, motion, color, size = 0.5 }: {
  points: [number, number, number][];
  motion: "snow" | "twinkle" | "mote";
  color: string;
  size?: number;
})
{
  return points.map(([x, y, delay]) => (
    <rect key={x} className={`learn-${motion}`} style={{ animationDelay: `-${delay}s` }}
      x={x} y={y} width={size} height={size} fill={color} />
  ));
}

function NightWindow()
{
  return (
    <g>
      <polygon points="41,18 53,18 50,34 33,34" fill="rgba(150,180,255,.035)" />
      <rect x="40" y="4" width="14" height="15" fill="#2b2f36" />
      <rect x="41" y="5" width="12" height="13" fill="#131a28" />
      <Specks motion="snow" color="#e9eef8" points={[
        [42, 5, 0], [44.5, 5, 1.3], [47.8, 5, 0.6], [50.2, 5, 2.1],
        [52, 5, 1], [43.2, 5, 2.6], [49, 5, 3.2],
      ]} />
      <rect x="46.5" y="5" width="1" height="13" fill="#2b2f36" />
      <rect x="41" y="11" width="12" height=".8" fill="#2b2f36" />
      <rect x="39" y="19" width="16" height="1" fill="#3a3f47" />
      <PixelArt x={48.6} y={6.2} rows={[".mm.", "mmmk", "mmmm", ".mm."]}
        palette={{ m: "#f3ecdc", k: "#d9d0bd" }} />
      <Specks motion="twinkle" color="#dbe6ff" points={[
        [42.5, 7, 0], [44, 14.5, 0.5], [51, 15, 1.1], [43.5, 9.3, 1.4], [49.6, 12.4, 0.8],
      ]} />
    </g>
  );
}

function Desk()
{
  return (
    <g>
      <polygon className="learn-cone" points="44.5,23 47.5,23 46,28 34,28" fill="rgba(255,210,74,.09)" />
      <g transform="translate(36 21)"><Coach /></g>
      <Tiles x={24} y={28} rows={["W".repeat(30), "w".repeat(30)]} />
      <Tiles x={26} y={30} rows={["ww", "ww", "ww", "ww"]} />
      <Tiles x={51} y={30} rows={["ww", "ww", "ww", "ww"]} />

      <Tiles x={26} y={24} rows={[".rrrrrr.", "gggggggp", ".cccccc.", "rrrrrrrp"]} />
      <Tiles x={31.5} y={25} rows={["lll", "lll", "lll"]} />
      <rect x="34.5" y="25.4" width=".5" height="1.2" fill="#a6aeb8" />
      <Specks motion="mote" color="rgba(235,235,235,.5)" points={[[32, 23.5, 0], [33, 23, 1.6]]} />

      <Tiles x={48} y={27} rows={["LLLLL"]} />
      <Tiles x={50} y={21} rows={["l", "l", "l", "l", "l", "l"]} />
      <Tiles x={46} y={20} rows={["lllll"]} />
      <Tiles x={44} y={21} rows={["LLLL"]} />
      <rect className="learn-flicker" x="44.5" y="22" width="3" height=".8" fill="#ffd24a" />

      <g className="learn-page">
        <Tiles x={35} y={25} rows={[".ppp..ppp.", "pppppPpppp", "cccccccccc"]} />
      </g>
      <g className="learn-turn">
        <Tiles x={35} y={24} rows={["......pp..", ".ppp.pp...", "pppppPp...", "cccccccccc"]} />
      </g>
      <Specks motion="mote" color="#ffe27a" size={0.6}
        points={[[34.6, 24, 0], [44.4, 24.2, 1.2], [33.8, 22.6, 2.4]]} />
      <g className="learn-idea">
        <g className="learn-flicker">
          <PixelArt x={38} y={15.5} rows={[".ww.", "wyyy", "yyyy", ".oo.", ".bb."]}
            palette={{ w: "#fff3b0", y: "#ffd24a", o: "#f29a1f", b: "#8c8680" }} />
        </g>
      </g>
    </g>
  );
}

const Study = memo(function Study()
{
  return (
    <svg viewBox="0 0 56 40" width="100%" height="100%" preserveAspectRatio="xMaxYMax slice" shapeRendering="crispEdges">
      <rect y="34" width="56" height="6" fill="var(--learn-floor)" />
      <rect y="34" width="56" height=".35" fill="rgba(255,255,255,.05)" />
      <NightWindow />
      <PixelArt x={15} y={9} raised rows={["rr.cc.gg.yy.rr", "rr.cc.gg.yy.rr", "rrpccpggpyypr."]}
        palette={{ ...palette, y: "#e8c547", p: "#a68a6a" }} />
      <Tiles x={13} y={12} rows={["W".repeat(18)]} />
      <Tiles x={17} y={27} rows={[".g.g.", "gg.gg", ".ggg.", "..g..", ".WWW.", ".www.", ".www."]} />
      <Desk />
    </svg>
  );
});

/** Sits behind the Learn page, fading away under the text. */
export function LearnRoom({ className }: { className?: string }) {
  return (
    <div aria-hidden="true" className={`learn-room learn-pixel ${className ?? ""}`}>
      <Study />
    </div>
  );
}

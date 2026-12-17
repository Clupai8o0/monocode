import { useEffect, useState } from "react";
import type { Hat } from "../../model/types";
import { HEAD_TOP, HEART } from "./face";
import { PixelArt } from "./PixelArt";

const hand = [
  "......ooooooooo...", ".....ossssssssso..", "....osshhssssssso.",
  "..oosshhssssssssso", ".ossssssssssssssso", "osssssssssssddddso",
  "osssssssssssssssso",
];
const raised = [
  ...hand, ".ossossossossosso.", "..ooossossossosso.", "....ossossossosso.",
  ".....ooossossooo..", "........oo.oo.....",
];
const pressed = [...hand, ".ossoddossossoddo.", "..oo.oooddoddooo..", "........oo.oo....."];
const skin = { o: "#4a2c1e", s: "#f2c39b", d: "#d2966c", h: "#fde0c6" };
const heart = [".o.o.", "ooooo", ".ooo.", "..o.."];
const height = { santa: 9, beanie: 6, pumpkin: 6, leaf: 2, flower: 1, shades: 0 };
const pressure = [0, 0.5, 1, 1, 0.5];

export function usePet(still: boolean)
{
  const [frame, setFrame] = useState(-1);
  const petting = frame >= 0 && !still;
  useEffect(() => {
    if (!petting) {
      return;
    }
    // Five frames per 300 ms pat, three pats. A second click restarts it.
    const timer = window.setInterval(() => {
      setFrame((f) => f === 14 ? -1 : f + 1);
    }, 60);
    return () => window.clearInterval(timer);
  }, [petting]);
  useEffect(() => {
    if (still) {
      setFrame(-1);
    }
  }, [still]);
  return {
    pet: still ? undefined : () => setFrame(0),
    petting,
    press: petting ? pressure[frame % pressure.length] : 0,
  };
}

export function Pet({ press, hat }: { press: number; hat?: Hat | null })
{
  const rows = press === 1 ? pressed : raised;
  const top = HEAD_TOP + Math.round(press * 3) - (hat ? height[hat] : 0);
  return (
    <g shapeRendering="crispEdges">
      <PixelArt x={9} y={top - rows.length + (press ? 1 : 0)} rows={rows} palette={skin} />
      {[3, 28].map((x) => (
        <g key={x} className="learn-heart">
          <PixelArt x={x} y={hat ? 11 : 16} rows={heart} palette={{ o: HEART }} />
        </g>
      ))}
    </g>
  );
}

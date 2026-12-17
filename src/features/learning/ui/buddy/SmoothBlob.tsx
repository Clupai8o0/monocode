import type { Hat } from "../../model/types";
import { BLUE, CX, HEAD_TOP, HEART, INK, RX, type Face } from "./face";

function SmoothHat({ hat }: { hat: Hat })
{
  // Coordinates are fractions of the head radius, measured from the crown.
  switch (hat) {
    case "santa":
      return (
        <>
          <path d="M-.6 .2 Q-.15 -.8 .62 -.46 Q.42 -.1 .6 .2Z" fill="#e5484d" />
          <rect x="-.7" y=".02" width="1.4" height=".26" rx=".13" fill="#f3f1ec" />
          <circle cx=".64" cy="-.46" r=".13" fill="#f3f1ec" />
        </>
      );
    case "beanie":
      return (
        <>
          <path d="M-.66 .3 Q0 -.78 .66 .3Z" fill="#e8c547" />
          <rect x="-.7" y=".08" width="1.4" height=".24" rx=".1" fill="#c9a52f" />
          <circle cy="-.42" r=".14" fill="#f3f1ec" />
        </>
      );
    case "leaf":
      return (
        <>
          <path d="M.05 .02 q.05 -.2 .12 -.26" stroke="#8a6748" strokeWidth=".06" fill="none" strokeLinecap="round" />
          <ellipse cx=".34" cy="-.34" rx=".28" ry=".14" transform="rotate(-35 .34 -.34)" fill="#f08a3c" />
        </>
      );
    case "flower":
      return (
        <g transform="translate(.3 -.1)">
          {[0, 72, 144, 216, 288].map((a) => (
            <circle key={a} transform={`rotate(${a})`} cx=".12" r=".09" fill="#ff9ecf" />
          ))}
          <circle r=".07" fill="#ffd24a" />
        </g>
      );
    case "pumpkin":
      return (
        <>
          <path d="M0 -.3 q.03 -.14 .12 -.18" stroke="#4f8a3c" strokeWidth=".07" fill="none" strokeLinecap="round" />
          <ellipse cy="-.1" rx=".36" ry=".24" fill="#f08a3c" />
          <path d="M-.12 -.3 Q-.2 -.1 -.12 .1 M.12 -.3 Q.2 -.1 .12 .1" stroke="#d9692a" strokeWidth=".04" fill="none" />
        </>
      );
    case "shades":
      return null;
  }
}

const mouths = {
  idle: "M-.75 0 H.75",
  happy: "M-.825 -.1 Q0 .75 .825 -.1",
  think: "M-.58 .232 a.58 .667 0 1 0 1.16 0 a.58 .667 0 1 0 -1.16 0",
  sad: "M-.825 .5 Q0 -.35 .825 .5",
};

export function SmoothBlob({ gaze, mood, hat, petting, press }: Face)
{
  const rx = RX * (1 + 0.125 * press);
  const ry = RX * 0.92 * (1 - 0.3125 * press);
  const r = RX * 0.085;
  const tilt = gaze.x * 4;
  const spread = 2.7 * (1 - Math.abs(gaze.x) * 0.1);
  const x = CX + (0.08 + gaze.x * 0.3) * rx + gaze.x * r * 0.45;
  const cy = HEAD_TOP + press * 3 + ry;
  const y = cy + (-0.5 + gaze.y * 0.15) * ry + gaze.y * r * 0.35;
  return (
    <>
      <g transform={`rotate(${tilt} ${CX} ${cy})`}>
        <ellipse cx={CX} cy={cy} rx={rx} ry={ry} fill={BLUE} />
        {hat && (
          <g transform={`translate(${CX} ${cy - ry}) scale(${rx})`}>
            <SmoothHat hat={hat} />
          </g>
        )}
      </g>
      <g transform={`translate(${x} ${y}) rotate(${tilt}) scale(${r})`}>
        {[-1, 1].map((side) => (
          <g key={side} transform={`translate(${side * spread} 0)`}>
            {mood === "happy" && (
              <ellipse cx={side * 1.2} cy="2" rx="1.6" ry=".9" fill={HEART} opacity=".6" />
            )}
            {hat === "shades" ? (
              <>
                <rect x="-1.8" y="-1.3" width="3.6" height="2.4" rx=".7" fill="#141414" />
                <rect x="-1.2" y="-.9" width="1.2" height=".45" rx=".2" fill="#fff" opacity=".35" />
              </>
            ) : petting ? (
              <path d="M-1.15 .4 Q0 -1.035 1.15 .4" fill="none" stroke={INK} strokeWidth=".6" strokeLinecap="round" />
            ) : (
              <g className="learn-eye">
                <ellipse rx=".92" ry="1.08" fill={INK} />
                <circle cx={-0.3 + gaze.x * 0.15} cy="-.38" r=".3" fill="#fff" opacity=".9" />
              </g>
            )}
          </g>
        ))}
        {hat === "shades" && <path d="M-1.1 -.5 h2.2" stroke="#141414" strokeWidth=".5" />}
        <path d={mouths[mood]} transform="translate(0 .45)" fill="none" stroke={INK} strokeWidth=".52" strokeLinecap="round" />
      </g>
    </>
  );
}

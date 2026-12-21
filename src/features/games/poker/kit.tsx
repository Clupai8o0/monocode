import { AGENTS, type AgentId } from "./agents";
import { cardLabel, type Card } from "./cards";
import {
  AVATARS, CARD_BACK_DOTS, CARD_BACK_MARK, CARD_H, CARD_SHAPE, CARD_W,
  COIN, cardInk, inkColor, rowsPath, type Rows,
} from "./sprites";

/** A sprite on its grid, scaled by whole numbers only. */
function Sprite({
  rows,
  scale = 2,
  colors = { "#": "currentColor" },
}: {
  rows: Rows;
  scale?: number;
  colors?: Record<string, string>;
}) {
  const width = rows[0]!.length;
  const height = rows.length;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width * scale}
      height={height * scale}
      shapeRendering="crispEdges"
      aria-hidden
    >
      {Object.entries(colors).map(([char, fill]) => (
        <path key={char} d={rowsPath(rows, char)} fill={fill} />
      ))}
    </svg>
  );
}

const COIN_COLORS = { "#": "var(--color-skill)", e: "color-mix(in srgb, var(--color-skill) 70%, var(--color-content))" };

export function Avatar({ id, talking = false }: { id: AgentId; talking?: boolean })
{
  const frames = AVATARS[id];
  return (
    <span className={talking ? "poker-talking" : undefined} style={{ color: AGENTS[id].color }}>
      <Sprite rows={talking ? frames.talk : frames.rest} />
    </span>
  );
}

/** An empty slot, a concealed card (null), or a face-up card. */
export function PixelCard({ card, scale }: { card?: Card | null; scale: number })
{
  const label = card === null ? "Face-down card" : card === undefined ? undefined : cardLabel(card);
  return (
    <svg
      viewBox={`0 0 ${CARD_W} ${CARD_H}`}
      width={CARD_W * scale}
      height={CARD_H * scale}
      shapeRendering="crispEdges"
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={!label || undefined}
      className={label ? "poker-card" : undefined}
    >
      <path d={rowsPath(CARD_SHAPE, "#")} fill={
        card === undefined ? "var(--color-selection)" :
        card === null ? "var(--poker-back)" : "var(--poker-face)"
      } />
      {card === null ? (
        <>
          <path d={rowsPath(CARD_BACK_DOTS, "#")} fill="currentColor" opacity={0.42} />
          <path d={rowsPath(CARD_BACK_MARK, "#")} fill="currentColor" />
        </>
      ) : card !== undefined ? (
        <path d={rowsPath(cardInk(card), "#")} fill={inkColor(card)} />
      ) : null}
    </svg>
  );
}

export function Chips({ amount }: { amount: number })
{
  return (
    <span className="inline-flex items-center gap-1 tabular-nums" title={String(amount)}>
      <Sprite rows={COIN} scale={1} colors={COIN_COLORS} />
      {amount.toLocaleString("en-US")}
    </span>
  );
}

export function Dealer()
{
  return (
    <span className="grid size-3.5 place-items-center rounded-full bg-content text-[10px] font-bold text-background-base"
      role="img" aria-label="Dealer button" title="Dealer">D</span>
  );
}

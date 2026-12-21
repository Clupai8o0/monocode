import { useLayoutEffect, useRef, type ReactNode } from "react";
import { AGENTS, type AgentId } from "../table/agents";
import {
  Avatar, Bubble, CardSlot, Coin, Felt, PixelCard, ShoeContext, Sprite, ThinkingLabel, flyCoins, type Bubbles,
} from "../table/kit";
import { BUTTON_MARK } from "../table/sprites";
import { formatTokens } from "../table/tokens";
import { resultLine } from "./match";
import { potTotal, type PokerSeat } from "./poker";
import { handName } from "./pokerEval";
import { handScores, recapHand } from "./pokerRecap";
import type { Table } from "./session";

type Props = {
  table: Table | null;
  picked: AgentId[];
  tokens: number;
  bubbles: Bubbles;
  idleLine: string;
  active: boolean;
  children: ReactNode;
};

function status({ hand, ids, game }: Table)
{
  if (game.result !== "playing") {
    return resultLine(game);
  }
  if (hand.result) {
    const { pots, net, shown } = hand.result;
    const main = pots[0];
    const winner = main.winners[0];
    const name = winner === 0 ? "You win" : `${AGENTS[ids[winner - 1]].name} wins`;
    const score = shown[winner];
    if (main.winners.length > 1) {
      return `Split pot · ${handName(score)}`;
    }
    if (score === undefined) {
      return `${name} ${formatTokens(net[winner])} · Everyone else folded`;
    }
    const prize = pots.length === 1 ? formatTokens(net[winner]) : "the main pot";
    return `${name} ${prize} · ${handName(score)}`;
  }
  if (hand.toAct < 0) {
    return hand.street === "river" ? "Showdown" : "Dealing…";
  }
  return "Your turn";
}

function SeatStatus({ seat, score, won }: { seat: PokerSeat; score?: number; won: boolean })
{
  if (seat.out) {
    return "Out";
  }
  if (seat.folded) {
    return "Folded";
  }
  if (score !== undefined) {
    return <span className={won ? "text-[var(--table-win)]" : ""}>{handName(score)}</span>;
  }
  if (won) {
    return <span className="text-[var(--table-win)]">Winner</span>;
  }
  if (seat.allIn) {
    return "All in";
  }
  return seat.bet > 0 ? <><Coin /> {formatTokens(seat.bet)}</> : null;
}

function Dealer()
{
  return <Sprite rows={BUTTON_MARK} scale={1} label="Dealer button" />;
}

function HandRecap({ table }: { table: Table })
{
  const names = ["You", ...table.ids.map(id => AGENTS[id].name)];
  const recap = recapHand(table.hand, table.log, names);
  return (
    <details className="poker-recap">
      <summary className="cursor-pointer text-content/80 hover:text-content">Hand recap</summary>
      <div className="absolute inset-x-3 top-1 z-30 flex flex-col gap-2 overflow-y-auto rounded-md bg-background-base p-3 shadow-lg"
        role="region" aria-label="Hand recap" tabIndex={0}>
        {recap.streets.map(line => <p key={line} className="text-content/75">{line}</p>)}
        {recap.results.map((line, i) => <p key={i}>{line}</p>)}
      </div>
    </details>
  );
}

export function PokerTable({ table, picked, tokens, active, bubbles, idleLine, children }: Props)
{
  const root = useRef<HTMLDivElement>(null);
  const shoe = useRef<HTMLDivElement>(null);
  const hand = table?.hand;
  const previous = useRef(hand);
  const ids = table?.ids ?? picked;
  const you = hand?.seats[0];
  const thinking = active && hand && hand.toAct > 0 ? ids[hand.toAct - 1] : null;
  const speakers = Object.keys(bubbles) as AgentId[];
  const speaker = active && hand && speakers[speakers.length - 1];
  const done = hand?.street === "done";
  const scores = done ? handScores(hand) : {};
  // Payouts include uncalled chips. Celebrate only a net win.
  const wonAt = (index: number) => (hand?.result?.net[index] ?? 0) > 0;
  // A new match can follow a first-hand bust. Its hand number is also 1.
  const dealKey = hand?.seats.map(seat => seat.hole.join("-")).join("/");

  // Compare consecutive snapshots only. A restored or background table must
  // never replay old wagers. Seats and the pot exist by this layout pass.
  useLayoutEffect(() => {
    const before = previous.current;
    previous.current = hand;
    if (!active || !hand || before === hand) {
      return;
    }
    const dealing = !before || before.street === "done";
    const seatAt = (i: number) => `[data-seat="${hand.seats[i].id}"]`;
    hand.seats.forEach((seat, i) => {
      if (seat.total > (dealing ? 0 : before.seats[i].total)) {
        flyCoins(root.current, seatAt(i), "[data-pot]", dealing ? 2 : 3);
      }
    });
    for (const pot of hand.result?.pots ?? []) {
      for (const winner of pot.winners) {
        flyCoins(root.current, "[data-pot]", seatAt(winner), 4);
      }
    }
  }, [active, hand]);

  return (
    <ShoeContext.Provider value={active ? shoe : null}>
      <div ref={root} data-table-phase={hand?.street ?? "idle"} className="poker-table relative flex flex-col">
        <Felt className="poker-felt inset-x-3" />
        <div className="poker-seats relative z-10 flex shrink-0 items-start justify-around px-2 pt-1">
          {ids.map((id, offset) => {
            const index = offset + 1;
            const seat = hand?.seats[index];
            const out = seat && (seat.out || (done && !seat.stack));
            const won = wonAt(index);
            const speaking = active && hand && bubbles[id];
            return (
              <div key={id} data-seat={id} data-out={out ? "" : undefined} aria-current={thinking === id || undefined}
                className="relative flex min-w-0 flex-1 flex-col items-center gap-0.5">
                <div className={`poker-seat-info relative flex items-center gap-1.5 ${out ? "opacity-45" : ""}`}>
                  <Avatar id={id} lively={active && (thinking === id || !!speaking || won)} />
                  <span className="flex flex-col text-[10px] leading-[13px] text-content/85">
                    {AGENTS[id].name}
                    <span className="flex items-center gap-1 text-content/55" title={String(seat?.stack ?? "")}>
                      {seat ? formatTokens(seat.stack) : "–"}
                      {hand?.button === index && <Dealer />}
                    </span>
                  </span>
                </div>
                <div className={`flex h-[42px] gap-0.5 ${seat?.folded ? done ? "opacity-45" : "invisible" : ""}`}>
                  {seat?.hole.map((card, i) => (
                    <PixelCard key={`${dealKey}-${i}`} card={done ? card : null} scale={2} delay={i * 70} />
                  ))}
                </div>
                <div className="poker-seat-status flex items-center justify-center gap-1 text-center text-[10px] leading-3 text-content/70">
                  {seat && <SeatStatus seat={seat} score={scores[index]} won={won} />}
                </div>
                {speaking && <Bubble text={speaking} className="absolute top-full z-30 mt-1" />}
              </div>
            );
          })}
        </div>

        <div className="poker-middle relative flex min-h-0 flex-1 flex-col items-center justify-center gap-2">
          <div className="poker-chat">
            {speaker && <Bubble text={`${AGENTS[speaker].name} · ${bubbles[speaker]}`} />}
          </div>
          <div ref={shoe} data-shoe="" className="absolute opacity-70">
            <PixelCard card={null} scale={2} decorative />
          </div>
          <div data-pot="" className="flex h-4 items-center gap-1 text-content/80">
            {hand && <><Coin /> pot {formatTokens(potTotal(hand))}</>}
          </div>
          <div data-board="" role="group" aria-label="Community cards" className="flex gap-1.5">
            {[0, 1, 2, 3, 4].map(i => {
              const card = hand?.board[i];
              return card === undefined ? <CardSlot key={i} scale={4} />
                : <PixelCard key={i} card={card} scale={4} delay={i < 3 ? i * 70 : 0} />;
            })}
          </div>
          <div role="status" data-table-status="" className="text-center leading-4 text-content/75">
            {!active ? "Paused" : thinking ? <ThinkingLabel key={thinking} id={thinking} /> : table ? status(table) : idleLine}
          </div>
        </div>

        <div className="poker-controls">
          <div data-seat="you" data-you-stack={you?.stack} data-you-bet={you?.bet} className="poker-you flex flex-col gap-1">
            <div className="flex items-center gap-1.5 text-content/80">
              you <span className="text-content/55">{formatTokens(you?.stack ?? tokens)}</span>
              {hand?.button === 0 && <Dealer />}
              {you && <SeatStatus seat={you} score={scores[0]} won={wonAt(0)} />}
            </div>
            <div role="group" aria-label="Your cards" data-you-cards="" className={`flex gap-1 ${you?.folded ? "opacity-45" : ""}`}>
              {you ? you.hole.map((card, i) => (
                <PixelCard key={`${dealKey}-${i}`} card={card} scale={3} delay={i * 70} />
              )) : <><CardSlot scale={3} /><CardSlot scale={3} /></>}
            </div>
          </div>
          {done && table && <HandRecap table={table} />}
          {children}
        </div>
      </div>
    </ShoeContext.Provider>
  );
}

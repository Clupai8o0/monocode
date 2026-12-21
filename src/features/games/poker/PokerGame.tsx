import { useState } from "react";
import { POKER_STAKES, defaultSeats, type AgentId, type TableMode } from "../table/agents";
import { ActionButton, Coin, SeatPicker, TableFrame } from "../table/kit";
import { BUMP_TOKENS, formatTokens } from "../table/tokens";
import { STACK_BIGS, blindsForHand, resultLine } from "./match";
import { legalActions, potTotal, type PokerAction } from "./poker";
import { PokerTable } from "./PokerTable";
import { MAX_AGENTS, recalledSeats, save } from "./session";
import { usePoker } from "./usePoker";
import "./poker.css";

const levels = { low: "Low", mid: "Mid", hard: "Hard" } as const;

function initialSeats()
{
  return recalledSeats()?.slice(0, MAX_AGENTS) ?? defaultSeats(Math.random);
}

export default function PokerGame({ active }: { active: boolean })
{
  const { table, bankroll, bubbles, running, deal, play, leave, refill } = usePoker(active);
  const [mode, setMode] = useState<TableMode>(table?.mode ?? "mid");
  const [picked, setPicked] = useState<AgentId[]>(initialSeats);
  const [raiseTo, setRaiseTo] = useState(0);
  const setup = !table || table.game.result === "left";
  const hand = setup ? undefined : table.hand;
  const stakes = POKER_STAKES[mode];
  const broke = !running && bankroll.tokens < stakes.big;
  const between = !hand || hand.street === "done";
  const legal = hand?.toAct === 0 ? legalActions(hand) : null;
  const low = legal ? Math.min(legal.minRaiseTo, legal.maxRaiseTo) : 0;
  const high = legal?.maxRaiseTo ?? 0;
  const amount = Math.max(low, Math.min(raiseTo, high));
  const allInCall = legal && !legal.canRaise && legal.callAmount === hand?.seats[0].stack;
  const next = running && table ? blindsForHand(table.game.hands + 1, table.game.stakes) : stakes;

  function dealNext()
  {
    setRaiseTo(0);
    deal(mode, picked);
  }

  function act(action: PokerAction)
  {
    setRaiseTo(0);
    play(action);
  }

  function call()
  {
    act(legal?.canCheck ? { type: "check" } : { type: "call" });
  }

  function allIn()
  {
    if (legal?.canRaise) {
      act({ type: "raise", to: high });
    } else if (allInCall) {
      call();
    }
  }

  function onKey(key: string)
  {
    if (key === " " && between && !broke) {
      dealNext();
    } else if (legal) {
      if (key === "f") {
        act({ type: "fold" });
      } else if (key === "c") {
        call();
      } else if (key === "r" && legal.canRaise) {
        act({ type: "raise", to: amount });
      } else if (key === "a") {
        allIn();
      }
    }
  }

  function sizeBet(fraction: number)
  {
    if (hand && legal) {
      setRaiseTo(hand.currentBet + Math.floor((potTotal(hand) + legal.callAmount) * fraction));
    }
  }

  return (
    <TableFrame active={active} label="Poker table" onKey={onKey}>
      <div className="poker-game h-full overflow-auto font-mono text-[11px]">
        <header className="flex h-9 items-center gap-3 px-3 text-content/70">
          <span className="flex items-center gap-1 text-content" title={`Tokens · ${bankroll.tokens}`}>
            <Coin /> {formatTokens(bankroll.tokens)}
          </span>
          {hand && table
            ? <span>Hand {table.game.hands} · Blinds {hand.smallBlind}/{hand.bigBlind}</span>
            : <span>Best {formatTokens(bankroll.peak)}</span>}
          <select aria-label="Difficulty" value={running && table ? table.mode : mode} disabled={running}
            title={running ? "Difficulty stays fixed for this game" : "Difficulty"}
            className="ml-auto h-7 rounded-full bg-selection-strong px-2 font-sans text-xs font-medium text-content enabled:cursor-pointer enabled:hover:bg-selection-emphasis"
            onChange={event => {
              setMode(event.target.value as TableMode);
              event.target.closest<HTMLElement>("[data-table-board]")?.focus({ preventScroll: true });
            }}>
            {Object.entries(levels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </header>
        <PokerTable active={active} table={setup ? null : table} picked={picked} tokens={bankroll.tokens}
          bubbles={bubbles} idleLine={table ? resultLine(table.game) : `Blinds ${stakes.small}/${stakes.big} · Buy-in ${formatTokens(Math.min(bankroll.tokens, stakes.big * STACK_BIGS))}`}>
          {between ? (
            <div className="poker-options flex flex-col items-end gap-2">
              {setup ? (
                <SeatPicker picked={picked} max={MAX_AGENTS} net={bankroll.rivals} onChange={ids => {
                  setPicked(ids);
                  save("seats", ids);
                }} />
              ) : running ? (
                <span className="text-content/60">Next blinds {next.small}/{next.big}</span>
              ) : null}
              <div className="flex flex-wrap justify-end gap-1.5">
                {!setup && <ActionButton label={running ? "Leave table" : "Change seats"} data-action="leave" onClick={leave} />}
                {broke
                  ? <ActionButton primary label={`Refill +${formatTokens(BUMP_TOKENS)}`} data-action="bump" onClick={refill} />
                  : <ActionButton primary icon="deal" label={running ? "Next hand" : setup ? "Deal" : "New game"}
                      keyHint="Space" data-action="deal" onClick={dealNext} />}
              </div>
            </div>
          ) : (
            <>
              {legal?.canRaise && (
                <div className="poker-sizing flex items-center justify-end gap-1.5">
                  <input type="range" aria-label="Raise to" min={low} max={high} step={1} value={amount}
                    className="table-slider min-w-0 flex-1" onChange={event => setRaiseTo(Number(event.target.value))} />
                  <ActionButton label="½ pot" data-action="half-pot" onClick={() => sizeBet(0.5)} />
                  <ActionButton label="Pot" data-action="pot" onClick={() => sizeBet(1)} />
                </div>
              )}
              <div className="poker-actions flex justify-end gap-1.5">
                <ActionButton icon="fold" label="Fold" keyHint="F" data-action="fold" disabled={!legal}
                  onClick={() => act({ type: "fold" })} />
                <ActionButton primary icon="check" label={legal?.canCheck ? "Check" : legal ? `Call ${legal.callAmount}` : "Call"}
                  keyHint="C" data-action="call" disabled={!legal} onClick={call} />
                <ActionButton icon="raise" label={legal?.canRaise ? `Raise to ${amount}` : "Raise"}
                  keyHint="R" data-action="raise" disabled={!legal?.canRaise} onClick={() => act({ type: "raise", to: amount })} />
                <ActionButton icon="allIn" label="All in" keyHint="A" data-action="max"
                  disabled={!legal?.canRaise && !allInCall} onClick={allIn} />
              </div>
            </>
          )}
        </PokerTable>
      </div>
    </TableFrame>
  );
}

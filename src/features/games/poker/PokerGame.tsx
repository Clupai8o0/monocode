import { useEffect, useRef, useState } from "react";
import {
  AGENTS, AGENT_IDS, POKER_STAKES, defaultSeats, fillSeats, type AgentId, type TableMode,
} from "./agents";
import { Avatar, Chips, PixelCard } from "./kit";
import { STACK_BIGS, blindsForHand, resultLine } from "./match";
import { legalActions, potTotal, type PokerAction } from "./poker";
import { PokerTable } from "./PokerTable";
import { BUMP_TOKENS, MAX_AGENTS, recalledSeats, rivalLine, save, type Bankroll } from "./tokens";
import { usePoker } from "./usePoker";
import "./table.css";

const levels = { low: "Low", mid: "Mid", hard: "Hard" } as const;

function SeatPicker({ picked, bankroll, onChange }: {
  picked: AgentId[];
  bankroll: Bankroll;
  onChange: (ids: AgentId[]) => void;
})
{
  const extras = fillSeats(picked, 2).slice(picked.length);
  return (
    <div role="group" aria-label="Choose opponents" className="flex flex-col gap-1">
      <div className="mb-1 flex items-center justify-between text-content/65">
        <span>Choose opponents</span>
        <span>{extras.length ? `Adding ${extras.map(id => AGENTS[id].name).join(" and ")}` : `${picked.length} of ${MAX_AGENTS}`}</span>
      </div>
      {AGENT_IDS.map(id => {
        const { name } = AGENTS[id];
        const on = picked.includes(id);
        const net = bankroll.rivals[id] ?? 0;
        return (
          <button key={id} type="button" aria-label={name} aria-pressed={on}
            disabled={!on && picked.length >= MAX_AGENTS}
            className="poker-seat-choice flex items-center gap-3 rounded-md px-3 hover:bg-selection-hover aria-pressed:bg-selection-strong"
            title={rivalLine(name, net)}
            onClick={() => onChange(on ? picked.filter(other => other !== id) : [...picked, id])}>
            <Avatar id={id} />
            <span className="text-[13px] font-medium">{name}</span>
            <span className="ml-auto text-content/65">
              {net !== 0 && `${net > 0 ? "+" : ""}${net.toLocaleString("en-US")}`}
            </span>
            <span className="grid size-4 place-items-center rounded bg-selection" aria-hidden>
              {on ? "✓" : ""}
            </span>
          </button>
        );
      })}
    </div>
  );
}

function initialSeats()
{
  return recalledSeats()?.slice(0, MAX_AGENTS) ?? defaultSeats(Math.random);
}

export default function PokerGame({ active }: { active: boolean })
{
  const root = useRef<HTMLDivElement>(null);
  const { table, bankroll, line, running, deal, play, leave, refill } = usePoker(active);
  const [mode, setMode] = useState<TableMode>(table?.mode ?? "mid");
  const [picked, setPicked] = useState(initialSeats);
  const [raiseTo, setRaiseTo] = useState(0);
  const hand = table?.hand;
  const setup = !table || table.game.result === "left";
  const stakes = POKER_STAKES[mode];
  const broke = !running && bankroll.tokens < stakes.big;
  const between = !hand || hand.street === "done";
  const legal = hand?.toAct === 0 ? legalActions(hand) : null;
  const low = legal ? Math.min(legal.minRaiseTo, legal.maxRaiseTo) : 0;
  const high = legal?.maxRaiseTo ?? 0;
  const amount = Math.max(low, Math.min(raiseTo, high));
  const allInCall = legal && !legal.canRaise && legal.callAmount === hand?.seats[0].stack;
  const next = table && running ? blindsForHand(table.game.hands + 1, table.game.stakes) : stakes;

  function focus()
  {
    root.current?.focus({ preventScroll: true });
  }

  useEffect(() => {
    if (active) {
      focus();
    }
  }, [active]);

  function dealNext()
  {
    focus();
    deal(mode, picked);
  }

  function act(action: PokerAction)
  {
    focus();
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

  function keyDown(event: KeyboardEvent)
  {
    // The games dock focuses the tab panel itself on a switch.
    const el = root.current;
    const target = event.target instanceof Element ? event.target : document.activeElement;
    if (!el || !target || (!el.contains(target) && target !== el.closest('[role="tabpanel"]'))) {
      return;
    }
    if (!active || event.defaultPrevented || event.isComposing ||
        event.altKey || event.ctrlKey || event.metaKey || target instanceof HTMLSelectElement) {
      return;
    }
    const key = event.key.toLowerCase();
    if (key === " " && target instanceof HTMLButtonElement) {
      return;
    }
    if (![" ", "f", "c", "r", "a"].includes(key)) {
      return;
    }
    event.stopPropagation();
    event.preventDefault();
    if (event.repeat) {
      return;
    }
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

  useEffect(() => {
    if (active) {
      window.addEventListener("keydown", keyDown, true);
      return () => window.removeEventListener("keydown", keyDown, true);
    }
  });

  function sizeBet(fraction: number)
  {
    if (hand && legal) {
      setRaiseTo(hand.currentBet + Math.floor((potTotal(hand) + legal.callAmount) * fraction));
    }
  }

  return (
    <div ref={root} role="group" aria-label="Poker table" data-table-phase={setup ? "idle" : table.hand.street}
      tabIndex={0} inert={!active}
      onMouseDown={event => {
        if (!(event.target instanceof Element && event.target.closest("input, select"))) {
          event.preventDefault();
          focus();
        }
      }}
      className="poker-game h-full min-h-0 w-full overflow-y-auto bg-background-base text-xs text-content tabular-nums select-none">
      <div className="poker-layout">
        <header className="flex items-center gap-3">
          <span className="flex items-center gap-1 font-medium">Tokens <Chips amount={bankroll.tokens} /></span>
          <span className="text-content/60">Best {bankroll.peak.toLocaleString("en-US")}</span>
          <select aria-label="Difficulty" value={running && table ? table.mode : mode} disabled={running}
            title={running ? "Difficulty stays fixed for this game" : "Difficulty"}
            className="ml-auto h-7 rounded-full bg-selection-strong px-2 font-medium enabled:cursor-pointer enabled:hover:bg-selection-emphasis"
            onChange={event => setMode(event.target.value as TableMode)}>
            {Object.entries(levels).map(([value, label]) => (
              <option key={value} value={value}>{label}</option>
            ))}
          </select>
        </header>

        {setup ? (
          <div className="poker-setup">
            <div className="poker-intro flex items-center gap-4 rounded-xl px-4">
              <div aria-hidden className="flex -space-x-3">
                <span className="-rotate-12"><PixelCard card={null} scale={2} /></span>
                <span className="rotate-6"><PixelCard card={null} scale={2} /></span>
              </div>
              <div>
                <h2 className="mb-1 text-sm font-semibold">{table ? resultLine(table.game) : "Texas hold’em"}</h2>
                <p className="text-content/75">
                  Blinds {stakes.small}/{stakes.big} · Buy-in <Chips amount={Math.min(bankroll.tokens, stakes.big * STACK_BIGS)} />
                </p>
              </div>
            </div>
            <SeatPicker picked={picked} bankroll={bankroll} onChange={ids => {
              setPicked(ids);
              save("seats", ids);
            }} />
          </div>
        ) : (
          <PokerTable hand={table.hand} ids={table.ids} game={table.game} line={line} active={active} />
        )}

        {between ? (
          <div className="flex flex-col gap-2">
            {table && running && (
              <span className="text-center text-content/65">
                Hand {table.game.hands + 1} · Blinds {next.small}/{next.big}
              </span>
            )}
            {broke && <span className="text-center">You need {stakes.big} tokens for this table.</span>}
            <div className="flex gap-2">
              {!setup && (
                <button type="button" className="poker-button flex-1" onClick={() => {
                  focus();
                  leave();
                }}>
                  {running ? "Leave table" : "Change seats"}
                </button>
              )}
              {broke ? (
                <button type="button" className="poker-button poker-primary flex-1" onClick={() => {
                  focus();
                  refill();
                }}>
                  Refill +{BUMP_TOKENS.toLocaleString("en-US")}
                </button>
              ) : (
                <button type="button" className="poker-button poker-primary flex-1" onClick={dealNext} aria-keyshortcuts="Space">
                  {running ? "Next hand" : setup ? "Deal" : "New game"}
                  <kbd aria-hidden>Space</kbd>
                </button>
              )}
            </div>
          </div>
        ) : (
          <div className="poker-controls">
            {legal?.canRaise && (
              <div className="flex items-center gap-2">
                <span>Raise to <b>{amount}</b></span>
                <input type="range" aria-label="Raise to" min={low} max={high} step={1} value={amount}
                  className="min-w-0 flex-1 cursor-pointer accent-accent"
                  onChange={event => setRaiseTo(Number(event.target.value))} />
                <button type="button" className="poker-preset" onClick={() => sizeBet(0.5)}>½ pot</button>
                <button type="button" className="poker-preset" onClick={() => sizeBet(1)}>Pot</button>
              </div>
            )}
            <div className="poker-actions">
              <button type="button" className="poker-button" disabled={!legal} aria-keyshortcuts="F"
                onClick={() => act({ type: "fold" })}>Fold <kbd aria-hidden>F</kbd></button>
              <button type="button" className="poker-button poker-primary" disabled={!legal} aria-keyshortcuts="C"
                onClick={call}>{legal?.canCheck ? "Check" : legal ? `Call ${legal.callAmount}` : "Call"} <kbd aria-hidden>C</kbd></button>
              <button type="button" className="poker-button" disabled={!legal?.canRaise} aria-keyshortcuts="R"
                onClick={() => act({ type: "raise", to: amount })}>Raise <kbd aria-hidden>R</kbd></button>
              <button type="button" className="poker-button" disabled={!legal?.canRaise && !allInCall} aria-keyshortcuts="A"
                onClick={allIn}>All in <kbd aria-hidden>A</kbd></button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

import { lazy, Suspense, useEffect, useRef, useState, type ComponentType, type ReactNode, type RefObject } from "react";
import { X } from "../../../shared/ui/icons";
import { GRID_GAMES, type GridGame } from "../../terminal/arcade/gridGames";
import { ArcadeCanvas, INITIAL_STATS } from "../../terminal/ui/ArcadeCanvas";

type DockGame = GridGame | {
  id: string;
  label: string;
  load: () => Promise<{ default: ComponentType<{ active: boolean }> }>;
};

// The slider leads with Pac-man. The dock starts with Blocks.
export const DOCK_GAMES: readonly DockGame[] = [
  ...GRID_GAMES.slice(1),
  GRID_GAMES[0],
  { id: "poker", label: "Poker", load: () => import("../poker/PokerGame") },
  { id: "sort", label: "Sort", load: () => import("../sort/SortGame") },
  { id: "solitaire", label: "Solitaire", load: () => import("../solitaire/SolitaireGame") },
  { id: "chess", label: "Chess", load: () => import("../chess/ChessGame") },
];

const panels = DOCK_GAMES.map(game => "idleDim" in game
  ? { id: game.id, arcade: game }
  : { id: game.id, Component: lazy(game.load) });

const LAST_KEY = "monocode.games.last";

function read(key: string)
{
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function remember(key: string, value: string)
{
  try {
    localStorage.setItem(key, value);
  } catch {
    // The game is still playable with storage disabled.
  }
}

function lastGame()
{
  const id = read(LAST_KEY);
  return DOCK_GAMES.find(game => game.id === id)?.id ?? "blocks";
}

function bestScore(key: string)
{
  const score = Number(read(key));
  return Number.isSafeInteger(score) && score > 0 ? score : 0;
}

function ArcadePanel({ game, controls, active }: { game: GridGame; controls: RefObject<HTMLDivElement | null>; active: boolean })
{
  const bestKey = `monocode.games.best.${game.id}`;
  const [best, setBest] = useState(() => bestScore(bestKey));
  const [{ score, lives, over }, setStats] = useState(INITIAL_STATS);

  useEffect(() => {
    if (score > best) {
      const stored = bestScore(bestKey);
      if (score > stored) {
        remember(bestKey, String(score));
      }
      setBest(Math.max(score, stored));
    }
  }, [bestKey, best, score]);

  return (
    <>
      <div className="flex items-center gap-5 px-4 py-3 font-mono text-xs text-content/60 tabular-nums">
        <span>Score <strong className="text-content">{score}</strong></span>
        <span>Best <strong className="text-content">{best}</strong></span>
        {game.lives && <span className="ml-auto">Lives <strong className="text-content">{lives}</strong></span>}
      </div>
      <div className="relative min-h-0 flex-1 overflow-hidden">
        <ArcadeCanvas game={game} active={active} playing controls={controls} onStats={setStats} />
      </div>
      <p className="px-3 pt-3 text-center text-xs text-content/75">
        {over ? (game.hasAction ? "Game over · Space to retry" : "Game over") : game.hint}
      </p>
    </>
  );
}

/** The game chips and the picked game. Used by the dock and by the Play page. */
export function GamesArea({ active = true, trailing }: { active?: boolean; trailing?: ReactNode })
{
  const [selected, setSelected] = useState(lastGame);
  const [opened, setOpened] = useState(() => new Set(active ? [selected] : []));
  const panel = useRef<HTMLDivElement>(null);
  const tabs = useRef<HTMLDivElement>(null);

  function revealSelection()
  {
    tabs.current?.querySelector('[aria-selected="true"]')?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
  }

  useEffect(() => {
    if (active && tabs.current && typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(revealSelection);
      observer.observe(tabs.current);
      return () => observer.disconnect();
    }
  }, [active]);

  useEffect(() => {
    if (active) {
      setOpened(previous => previous.has(selected) ? previous : new Set(previous).add(selected));
      revealSelection();
      panel.current?.focus();
    }
  }, [selected, active]);

  function pick(id: string)
  {
    remember(LAST_KEY, id);
    setSelected(id);
    if (id === selected) {
      revealSelection();
      panel.current?.focus();
    }
  }

  return (
    <>
      <header className="flex items-center gap-2 px-3 pt-4">
        <div ref={tabs} role="tablist" aria-label="Games" className="flex min-w-0 flex-1 scroll-px-1 overflow-x-auto rounded-lg bg-selection-subtle p-1">
          {DOCK_GAMES.map(({ id, label }, index) => (
            <button key={id} type="button" role="tab" id={`game-${id}`} aria-controls={`panel-${id}`}
              aria-selected={selected === id} tabIndex={selected === id ? 0 : -1}
              className="h-8 grow shrink-0 rounded-md px-3 text-xs font-medium whitespace-nowrap text-content/60 hover:text-content focus-visible:outline-2 focus-visible:outline-accent aria-selected:bg-selection-strong aria-selected:text-content motion-safe:active:scale-95"
              onClick={() => pick(id)}
              onKeyDown={event => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  const next = index + (event.key === "ArrowLeft" ? -1 : 1);
                  // Browse without loading a game until Enter or Space selects it.
                  tabs.current?.querySelectorAll("button")[(next + DOCK_GAMES.length) % DOCK_GAMES.length].focus();
                }
              }}>
              {label}
            </button>
          ))}
        </div>
        {trailing}
      </header>
      {panels.map(({ id, arcade, Component }) => {
        const shown = id === selected;
        return (
          <div key={id} role="tabpanel" id={`panel-${id}`} aria-labelledby={`game-${id}`}
            ref={shown ? panel : null} tabIndex={shown ? 0 : -1}
            className={shown ? "flex min-h-0 flex-1 flex-col outline-none" : "hidden"}>
            {shown && arcade && <ArcadePanel game={arcade} controls={panel} active={active} />}
            {Component && (opened.has(id) || (shown && active)) && (
              <Suspense fallback={null}>
                <Component active={active && shown} />
              </Suspense>
            )}
          </div>
        );
      })}
    </>
  );
}

type Props = {
  busy: boolean;
  belowMenu?: boolean;
  onClose: () => void;
};

export function GamesDock({ busy, belowMenu, onClose }: Props)
{
  const [sawBusy, setSawBusy] = useState(busy);

  useEffect(() => {
    if (busy) {
      setSawBusy(true);
    }
  }, [busy]);

  useEffect(() => {
    function escape(event: KeyboardEvent)
    {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]'))) {
        return;
      }
      // The workspace uses unclaimed Escape presses to stop a running agent.
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);

  return (
    <aside aria-label="Play" className={`games-dock fixed right-0 bottom-0 z-30 isolate flex w-[360px] max-w-full flex-col bg-background-base text-content shadow-xl ${belowMenu ? "top-17" : "top-10"}`}>
      <GamesArea trailing={
        <button type="button" aria-label="Close play panel" title="Close play panel (Esc)"
          className="grid size-8 place-items-center rounded-md text-content/60 hover:bg-selection hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
          onClick={onClose}>
          <X className="size-4" />
        </button>
      } />
      <footer className="flex h-9 shrink-0 items-center justify-end px-4 text-xs text-content/60">
        {sawBusy && !busy && <p role="status" className="mr-auto text-content">Your agents are done</p>}
        <span>Esc to close</span>
      </footer>
    </aside>
  );
}

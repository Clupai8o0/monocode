import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ActionButton, Felt, Sprite, TableFrame, readSave, reducedMotion, save, useDifficulty, useTableKey, type TableMode } from "../table/kit";
import { COLOURS_FOR, TUBE_SIZE, canPour, generate, isSolved, pour, pourCount, type Board, type Move } from "./colourSort";

/** Fork: colour sort, a calm pour puzzle. One level per seed, counted per mode. */

const EASE_OUT = "cubic-bezier(0.23, 1, 0.32, 1)";

/** Okabe-Ito leaning, and every colour also wears its own mark. */
const PAINT = ["#e69f00", "#56b4e9", "#009e73", "#f0e442", "#0072b2", "#d55e00", "#cc79a7", "#f4f1ea", "#7a5cc9"];
const MARKS: string[][] = [
  ["..#..", ".###.", "#####", ".###.", "..#.."],
  ["#...#", ".#.#.", "..#..", ".#.#.", "#...#"],
  ["#####", "#...#", "#...#", "#...#", "#####"],
  ["..#..", "..#..", "#####", "..#..", "..#.."],
  ["#.#.#", ".....", "#.#.#", ".....", "#.#.#"],
  [".....", "#####", ".....", "#####", "....."],
  ["#....", "##...", "###..", "####.", "#####"],
  ["#.#.#", ".#.#.", "#.#.#", ".#.#.", "#.#.#"],
  [".###.", "#...#", "#.#.#", "#...#", ".###."],
];
const NAMES = ["orange", "sky", "green", "yellow", "blue", "red", "pink", "white", "violet"];

function puzzle(mode: TableMode, level: number) {
  const seed = level * 7919 + COLOURS_FOR[mode] * 104_729;
  return generate(seed, COLOURS_FOR[mode]);
}

// The level seed plus pours also restores the undo stack.
function restore(mode: TableMode, key: string) {
  const saved = readSave<{ level: number; pours: Move[] }>(key);
  const level = saved && Number.isSafeInteger(saved.level) && saved.level > 0 ? saved.level : 1;
  const history: Board[] = [puzzle(mode, level)];
  const pours: Move[] = [];
  if (Array.isArray(saved?.pours)) {
    for (const move of saved.pours) {
      const board = history[history.length - 1];
      if (!Number.isInteger(move?.from) || !Number.isInteger(move?.to) || !canPour(board, move.from, move.to)) {
        break;
      }
      history.push(pour(board, move.from, move.to));
      pours.push(move);
    }
  }
  return { level, history, pours };
}

function Layer({ colour, scale }: { colour: number; scale: number }) {
  return (
    <div
      data-layer={colour}
      className="flex items-center justify-center rounded-[2px]"
      style={{ background: PAINT[colour], width: 26 * scale, height: 20 * scale, color: "rgba(0,0,0,0.42)" }}
    >
      <Sprite rows={MARKS[colour]!} scale={2 * scale} label={NAMES[colour]} />
    </div>
  );
}

export default function SortGame({ active }: { active: boolean }) {
  const key = useTableKey("sort", active);
  return <SortSession key={key} active={active} />;
}

function SortSession({ active }: { active: boolean }) {
  const { mode, chip } = useDifficulty("sort");
  return <SortTable key={mode} mode={mode} chip={chip} active={active} />;
}

function SortTable({ active, mode, chip }: { active: boolean; mode: TableMode; chip: ReactNode }) {
  const key = `monocode.games.sort.${mode}`;
  const [{ level, history, pours }, setGame] = useState(() => restore(mode, key));
  useEffect(() => {
    if (active) {
      save(key, { level, pours });
    }
  }, [active, key, level, pours]);

  const [held, setHeld] = useState<number | null>(null);
  const [landed, setLanded] = useState<{ tube: number; count: number } | null>(null);
  const tubes = useRef<(HTMLButtonElement | null)[]>([]);
  const box = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(312);
  const scale = width >= 520 && history[0].length <= 8 ? 1.25 : 1;

  const board = history[history.length - 1]!;
  const solved = isSolved(board);

  const start = (next: number) => {
    setGame({ level: next, history: [puzzle(mode, next)], pours: [] });
    setHeld(null);
    setLanded(null);
  };

  useEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === "undefined") {
      return;
    }
    const observer = new ResizeObserver(([entry]) => {
      if (entry?.contentRect.width) {
        setWidth(entry.contentRect.width);
      }
    });
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  const animations = useRef<Animation[]>([]);
  useLayoutEffect(() => {
    const el = landed ? tubes.current[landed.tube] : null;
    if (!el || !landed || reducedMotion()) {
      return;
    }
    const layers = [...el.querySelectorAll("[data-layer]")].slice(-landed.count);
    if (!layers[0]?.animate) {
      return;
    }
    const motions = layers.map((layer, index) =>
      layer.animate(
        [{ transform: "translateY(-14px)", opacity: 0 }, { transform: "none", opacity: 1 }],
        { duration: 240, delay: index * 50, easing: EASE_OUT, fill: "backwards" },
      ),
    );
    animations.current = motions;
    return () => {
      for (const motion of motions) {
        // A quick next pour or undo cancels the pending landing.
        void motion.finished.catch(() => undefined);
        motion.cancel();
      }
      animations.current = [];
    };
  }, [landed]);

  useLayoutEffect(() => {
    for (const motion of animations.current) {
      if (!active && motion.playState === "running") {
        motion.pause();
      } else if (active && motion.playState === "paused") {
        motion.play();
      }
    }
  }, [active]);

  const next = () => {
    if (solved) {
      start(level + 1);
    }
  };

  const undo = () => {
    if (history.length > 1) {
      setGame({ level, history: history.slice(0, -1), pours: pours.slice(0, -1) });
      setHeld(null);
      setLanded(null);
    }
  };

  const restart = () => start(level);

  const tap = (index: number) => {
    if (solved) {
      return;
    }
    if (held === null) {
      if (board[index]!.length > 0) {
        setHeld(index);
      }
      return;
    }
    if (held === index) {
      setHeld(null);
      return;
    }
    if (canPour(board, held, index)) {
      const count = pourCount(board, held, index);
      setGame({
        level,
        history: [...history, pour(board, held, index)],
        pours: [...pours, { from: held, to: index }],
      });
      setLanded({ tube: index, count });
      setHeld(null);
    } else if (board[index]!.length > 0) {
      setHeld(index);
    } else {
      setHeld(null);
    }
  };

  const onKey = (key: string) => {
    if (key === "u") {
      undo();
    } else if (key === "r") {
      restart();
    } else if ((key === "n" || key === " ") && solved) {
      next();
    }
  };

  const moves = history.length - 1;
  const rowWidth = (count: number) => count * (26 * scale + 6) + (count - 1) * 12;
  const columns = rowWidth(board.length) <= Math.min(width, 420) ? board.length : Math.ceil(board.length / 2);
  const lift = reducedMotion() ? "none" : `transform 160ms ${EASE_OUT}`;

  return (
    <TableFrame active={active} onKey={onKey} label="Colour sort">
      <div data-sort-solved={solved ? "" : undefined} className="relative flex h-full flex-col">
        <Felt className="inset-x-3 top-1 bottom-[52px]" />

        <div className="relative z-10 flex shrink-0 items-center justify-center gap-3 pt-3 font-mono text-[11px] text-content/60">
          {chip}
          <span className="text-content/85">Level {level}</span>
          <span>{moves} {moves === 1 ? "pour" : "pours"}</span>
        </div>

        <div ref={box} className="relative z-10 flex min-h-0 flex-1 items-center justify-center px-6">
          <div className="flex flex-wrap items-end justify-center gap-x-3 gap-y-6" style={{ width: rowWidth(columns) }}>
            {board.map((tube, index) => {
              const lifted = held === index;
              const target = held !== null && held !== index && canPour(board, held, index);
              return (
                <button
                  key={index}
                  ref={(el) => {
                    tubes.current[index] = el;
                  }}
                  type="button"
                  tabIndex={-1}
                  data-tube={index}
                  aria-label={`Tube ${index + 1}${tube.length ? `: ${tube.map((c) => NAMES[c]).join(", ")}` : ": empty"}`}
                  aria-pressed={lifted}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => tap(index)}
                  className={`flex cursor-pointer flex-col-reverse items-center gap-[3px] rounded-b-md rounded-t-sm p-[3px] ${
                    target ? "bg-content/20" : "bg-content/[0.09] hover:bg-content/15"
                  }`}
                  style={{
                    height: (20 * TUBE_SIZE + 3 * (TUBE_SIZE - 1)) * scale + 6,
                    transform: lifted ? "translateY(-10px)" : "none",
                    transition: lift,
                  }}
                >
                  {tube.map((colour, layer) => (
                    <Layer key={layer} colour={colour} scale={scale} />
                  ))}
                  {tube.length === 0 ? <div style={{ width: 26 * scale }} /> : null}
                </button>
              );
            })}
          </div>
        </div>

        <div className="relative z-10 flex h-[52px] shrink-0 items-center justify-center gap-2">
          {solved ? (
            <>
              <span className="font-mono text-[11px] text-content/70">Sorted in {moves}</span>
              <ActionButton primary label="Next" keyHint="N" data-action="next" onClick={next} />
            </>
          ) : (
            <>
              <ActionButton label="Undo" keyHint="U" data-action="undo" disabled={moves === 0} onClick={undo} />
              <ActionButton label="Restart" keyHint="R" data-action="restart" disabled={moves === 0} onClick={restart} />
            </>
          )}
        </div>
      </div>
    </TableFrame>
  );
}

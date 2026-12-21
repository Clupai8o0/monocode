import { useEffect, useRef, useState, type ReactNode } from "react";
import type { TableMode } from "../poker/agents";
import { seeded } from "../poker/seeded";
import { rowsPath, type Rows } from "../poker/sprites";
import "./table.css";

export type { TableMode };

export function readSave<T>(key: string): T | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null");
  } catch {
    return null;
  }
}

export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // Play continues in memory when storage is full or disabled.
  }
}

const tableKeys = {
  sort: ["mode", "low", "mid", "hard"],
  solitaire: ["mode", "state"],
  chess: ["mode", "match"],
};

// Play stays mounted behind the dock. Only remount a resumed table when
// another surface changed its save. A normal tab switch keeps even a selection.
export function useTableKey(game: keyof typeof tableKeys, active: boolean) {
  const [parked, setParked] = useState<(string | null)[] | null>(null);
  const [key, setKey] = useState(0);
  function snapshot() {
    try {
      return tableKeys[game].map(name => localStorage.getItem(`monocode.games.${game}.${name}`));
    } catch {
      return [];
    }
  }
  if (!active && !parked) {
    setParked(snapshot());
  } else if (active && parked) {
    if (snapshot().some((value, i) => value !== parked[i])) {
      setKey(key + 1);
    }
    setParked(null);
  }
  return key;
}

export function useDifficulty(game: keyof typeof tableKeys) {
  const key = `monocode.games.${game}.mode`;
  const [mode, setMode] = useState<TableMode>(() => {
    const saved = readSave<unknown>(key);
    return saved === "low" || saved === "hard" ? saved : "mid";
  });

  const chip = (
    <select aria-label="Difficulty" value={mode}
      className="h-7 cursor-pointer rounded-full bg-selection-strong px-2 font-sans text-xs font-medium text-content hover:bg-selection-emphasis"
      onChange={event => {
        const value = event.target.value as TableMode;
        setMode(value);
        save(key, value);
        event.target.closest<HTMLElement>("[data-table-board]")?.focus({ preventScroll: true });
      }}>
      <option value="low">Easy</option>
      <option value="mid">Mid</option>
      <option value="hard">Hard</option>
    </select>
  );
  return { mode, chip };
}

export function reducedMotion() {
  return window.matchMedia?.("(prefers-reduced-motion: reduce)").matches ?? false;
}

/** A session's dice. A test can fix them with `__MONOCODE_TABLE_SEED__`. */
export function tableSeed() {
  const fixed = (globalThis as { __MONOCODE_TABLE_SEED__?: number }).__MONOCODE_TABLE_SEED__;
  return fixed ?? Math.floor(Math.random() * 2 ** 31);
}

export function useRandom(salt: number) {
  const ref = useRef<ReturnType<typeof seeded> | null>(null);
  ref.current ??= seeded(tableSeed() + salt);
  return ref.current;
}

/** A sprite on its grid, scaled by whole numbers only. */
export function Sprite({
  rows,
  scale = 2,
  colors = { "#": "currentColor" },
  className,
  label,
}: {
  rows: Rows;
  scale?: number;
  colors?: Record<string, string>;
  className?: string;
  label?: string;
}) {
  const width = rows[0]!.length;
  const height = rows.length;
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      width={width * scale}
      height={height * scale}
      shapeRendering="crispEdges"
      className={className}
      role={label ? "img" : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
    >
      {Object.entries(colors).map(([char, fill]) => (
        <path key={char} d={rowsPath(rows, char)} fill={fill} />
      ))}
    </svg>
  );
}

export function Felt({ className = "" }: { className?: string }) {
  return (
    <div
      aria-hidden
      className={`pointer-events-none absolute ${className}`}
      style={{ background: "var(--table-felt)", clipPath: FELT_SHAPE }}
    />
  );
}

/** Walks the outline clockwise, one stair at a time round each corner. */
const FELT_SHAPE = (() => {
  const step = 8;
  const insets = [7, 5, 3, 2, 1, 0];
  const rows = insets.map((inset, row) => ({
    x: inset * step,
    top: row * step,
    bottom: (row + 1) * step,
  }));
  const points: string[] = [];
  for (const { x, top, bottom } of [...rows].reverse()) {
    points.push(`${x}px ${bottom}px`, `${x}px ${top}px`);
  }
  for (const { x, top, bottom } of rows) {
    points.push(`calc(100% - ${x}px) ${top}px`, `calc(100% - ${x}px) ${bottom}px`);
  }
  for (const { x, top, bottom } of [...rows].reverse()) {
    points.push(
      `calc(100% - ${x}px) calc(100% - ${bottom}px)`,
      `calc(100% - ${x}px) calc(100% - ${top}px)`,
    );
  }
  for (const { x, top, bottom } of rows) {
    points.push(`${x}px calc(100% - ${top}px)`, `${x}px calc(100% - ${bottom}px)`);
  }
  return `polygon(${points.join(",")})`;
})();

export function ActionButton({
  label,
  keyHint,
  icon,
  onClick,
  disabled,
  primary,
  ...rest
}: {
  label: string;
  keyHint?: string;
  icon?: ReactNode;
  onClick: () => void;
  disabled?: boolean;
  primary?: boolean;
  "data-action"?: string;
}) {
  return (
    <button
      type="button"
      aria-keyshortcuts={keyHint}
      disabled={disabled}
      onMouseDown={(event) => event.preventDefault()}
      onClick={onClick}
      {...rest}
      className={`table-button flex h-7 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-sm px-2 font-mono text-[11px] disabled:cursor-default disabled:opacity-35 ${
        primary
          ? "bg-content/15 text-content hover:bg-content/25"
          : "bg-content/[0.07] text-content/85 hover:bg-content/15"
      }`}
    >
      {icon}
      <span>{label}</span>
      {keyHint ? <span className="text-content/40">{keyHint}</span> : null}
    </button>
  );
}

export function TableFrame({ active, onKey, label, children }: {
  active: boolean;
  onKey: (key: string) => void;
  label: string;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (active) {
      root.current?.focus({ preventScroll: true });
    }
  }, [active]);

  useEffect(() => {
    if (!active) {
      return;
    }
    const keyDown = (event: KeyboardEvent) => {
      const el = root.current;
      const target = event.target instanceof Element ? event.target : document.activeElement;
      if (!el || !target || (!el.contains(target) && target !== el.closest('[role="tabpanel"]')) ||
          event.metaKey || event.ctrlKey || event.altKey || event.isComposing || event.defaultPrevented ||
          event.key.length !== 1 || target instanceof HTMLSelectElement ||
          (event.key === " " && target instanceof HTMLButtonElement)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      if (!event.repeat) {
        onKey(event.key.toLowerCase());
      }
    };
    window.addEventListener("keydown", keyDown, true);
    return () => window.removeEventListener("keydown", keyDown, true);
  }, [active, onKey]);

  return (
    <div ref={root} tabIndex={0} inert={!active} data-table-board={label} role="group" aria-label={label}
      onMouseDown={event => {
        if (!(event.target instanceof HTMLSelectElement)) {
          event.preventDefault();
          root.current?.focus({ preventScroll: true });
        }
      }}
      onClickCapture={event => { if (!active) { event.stopPropagation(); } }}
      className="relative h-full min-h-0 w-full overflow-hidden text-content tabular-nums outline-none select-none">
      {children}
    </div>
  );
}

import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { formatInteger } from "../../../shared/lib/numbers";
import {
  CALENDAR_WEEKS,
  dayCount,
  dayLevels,
  streak,
  weeksThatFit,
  type ContributionDay,
} from "../model/monoContributions";

const SQUARE = 8;
const GAP = 2;
const PITCH = SQUARE + GAP;
const GUTTER = 24;
const MIN_MONTH_GAP = 30;
/** Room a three-letter month needs, so the last one isn't clipped. */
const MONTH_WIDTH = 22;
const DEFAULT_WIDTH = GUTTER + CALENDAR_WEEKS * PITCH;

function parseDay(date: string): Date {
  const [year, month, day] = date.split("-").map(Number);
  return new Date(year, month - 1, day);
}

function dayDateLabel(date: string): string {
  return parseDay(date).toLocaleDateString(undefined, {
    weekday: "short",
    month: "short",
    day: "numeric",
  });
}

function dayBreakdown(day: ContributionDay): [string, string][] {
  if (dayCount(day) === 0) return [["Contributions", "None"]];
  const counts: [string, number][] = [
    ["Turns", day.turns],
    ["Commits", day.commits],
    ["Reviews", day.reviews],
    ["PRs opened", day.opened],
    ["PRs merged", day.merged],
  ];
  const rows = counts
    .filter(([, count]) => count > 0)
    .map(([name, count]): [string, string] => [name, formatInteger(count)]);
  if (day.additions > 0 || day.deletions > 0) {
    rows.push([
      "Lines",
      `+${formatInteger(day.additions)} −${formatInteger(day.deletions)}`,
    ]);
  }
  return rows;
}

function squareTitle(day: ContributionDay): string {
  const date = dayDateLabel(day.date);
  const count = dayCount(day);
  if (count === 0) return `${date}: No contributions`;
  const parts: string[] = [];
  if (day.turns) parts.push(`${day.turns} ${day.turns === 1 ? "turn" : "turns"}`);
  if (day.commits)
    parts.push(`${day.commits} ${day.commits === 1 ? "commit" : "commits"}`);
  if (day.reviews)
    parts.push(`${day.reviews} ${day.reviews === 1 ? "review" : "reviews"}`);
  if (day.opened) parts.push(`${day.opened} opened`);
  if (day.merged) parts.push(`${day.merged} merged`);
  const summary = `${formatInteger(count)} ${count === 1 ? "contribution" : "contributions"}`;
  return parts.length > 0 ? `${date}: ${summary} (${parts.join(", ")})` : `${date}: ${summary}`;
}

/**
 * Monotonic 5-step heatmap ramp anchored on the Mono's color and theme tokens,
 * so intensity moves clearly away from the surface in both light and dark modes.
 */
function levelStyle(level: number, color: string): CSSProperties | undefined {
  switch (level) {
    case 1:
      return {
        backgroundColor: `color-mix(in srgb, ${color} 28%, var(--color-background-base))`,
      };
    case 2:
      return {
        backgroundColor: `color-mix(in srgb, ${color} 52%, var(--color-background-base))`,
      };
    case 3:
      return {
        backgroundColor: `color-mix(in srgb, ${color} 78%, var(--color-background-base))`,
      };
    case 4:
      return {
        backgroundColor: `color-mix(in srgb, ${color} 92%, var(--color-content))`,
      };
    default:
      return undefined;
  }
}

/**
 * A Mono's 26-week contribution heatmap: columns of weeks from Sunday to
 * Saturday, shaded in 5 accessible steps. Narrow panels keep the latest weeks.
 */
export function MonoCalendar({
  days,
  color,
}: {
  days: readonly ContributionDay[];
  color: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(DEFAULT_WIDTH);
  const [activeIndex, setActiveIndex] = useState<number | null>(null);

  useLayoutEffect(() => {
    const node = frame.current;
    if (!node) return;
    const measure = () => {
      if (node.clientWidth > 0) setWidth(node.clientWidth);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(measure);
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const levels = useMemo(() => dayLevels(days), [days]);
  const total = useMemo(
    () => days.reduce((sum, day) => sum + dayCount(day), 0),
    [days],
  );
  const currentStreak = useMemo(() => streak(days), [days]);

  const totalWeeks = Math.max(1, Math.ceil(days.length / 7));
  const fits = weeksThatFit(width - GUTTER, PITCH, SQUARE, totalWeeks);
  const skip = Math.max(0, totalWeeks - fits);

  // Name a month above the first week column that starts in it.
  const months = useMemo(() => {
    const labels: { x: number; text: string }[] = [];
    let lastX = Number.NEGATIVE_INFINITY;
    for (let column = 0; column < fits; column += 1) {
      const startDay = days[(column + skip) * 7];
      if (!startDay) continue;
      const date = parseDay(startDay.date);
      const x = column * PITCH;
      if (
        (column !== 0 && date.getDate() > 7) ||
        x - lastX < MIN_MONTH_GAP ||
        GUTTER + x + MONTH_WIDTH > width
      ) {
        continue;
      }
      lastX = x;
      labels.push({
        x,
        text: date.toLocaleDateString(undefined, { month: "short" }),
      });
    }
    return labels;
  }, [days, fits, skip, width]);

  const shown = activeIndex != null ? days[activeIndex] : undefined;
  const tooltipLeft =
    activeIndex != null && Math.floor(activeIndex / 7) - skip > fits / 2;

  return (
    <div
      ref={frame}
      data-mono-calendar=""
      className="relative flex w-full flex-col gap-1.5 select-none"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 text-[11px] leading-4">
        <span className="tabular-nums text-content/70">
          {formatInteger(total)}{" "}
          {total === 1 ? "contribution" : "contributions"} in the last 6 months
        </span>
        <span className="tabular-nums text-content/45">
          Streak: {currentStreak} {currentStreak === 1 ? "day" : "days"}
        </span>
      </div>

      <div className="relative" style={{ height: 14 }}>
        {months.map((month) => (
          <span
            key={`${month.text}:${month.x}`}
            style={{ left: GUTTER + month.x }}
            className="absolute top-0 font-mono text-[10px] leading-[14px] text-content/45"
          >
            {month.text}
          </span>
        ))}
      </div>

      <div className="flex items-start">
        <div
          aria-hidden
          className="relative shrink-0 font-mono text-[10px] text-content/40"
          style={{ width: GUTTER, height: 7 * PITCH - GAP }}
        >
          {(
            [
              [1, "Mon"],
              [3, "Wed"],
              [5, "Fri"],
            ] as const
          ).map(([row, label]) => (
            <span
              key={label}
              style={{ top: row * PITCH - 2 }}
              className="absolute left-0 leading-[12px]"
            >
              {label}
            </span>
          ))}
        </div>

        <div
          role="group"
          aria-label="Contribution calendar"
          className="flex"
          style={{ gap: GAP }}
          onMouseLeave={() => setActiveIndex(null)}
        >
          {Array.from({ length: fits }, (_, column) => (
            <div key={column} className="flex flex-col" style={{ gap: GAP }}>
              {Array.from({ length: 7 }, (_, row) => {
                const index = (column + skip) * 7 + row;
                const day = days[index];
                if (!day) {
                  return (
                    <span
                      key={row}
                      aria-hidden
                      style={{ width: SQUARE, height: SQUARE }}
                    />
                  );
                }
                const count = dayCount(day);
                const level = levels[index] ?? 0;
                const label = squareTitle(day);
                return (
                  <button
                    key={day.date}
                    type="button"
                    data-day={day.date}
                    data-count={count}
                    data-level={level}
                    title={label}
                    aria-label={label}
                    style={{
                      width: SQUARE,
                      height: SQUARE,
                      ...levelStyle(level, color),
                    }}
                    onMouseEnter={() => setActiveIndex(index)}
                    onFocus={() => setActiveIndex(index)}
                    onBlur={() =>
                      setActiveIndex((current) =>
                        current === index ? null : current,
                      )
                    }
                    className={`block rounded-[2px] p-0 outline-none focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent ${
                      level === 0
                        ? "bg-content/[0.08]"
                        : "ring-1 ring-inset ring-content/[0.08]"
                    }`}
                  />
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div
        aria-hidden
        className="flex items-center justify-end gap-1.5 pt-0.5 font-mono text-[10px] text-content/40"
      >
        <span>Less</span>
        <span className="flex items-center" style={{ gap: GAP }}>
          {[0, 1, 2, 3, 4].map((level) => (
            <span
              key={level}
              style={{
                width: SQUARE,
                height: SQUARE,
                ...levelStyle(level, color),
              }}
              className={`block rounded-[2px] ${
                level === 0
                  ? "bg-content/[0.08]"
                  : "ring-1 ring-inset ring-content/[0.08]"
              }`}
            />
          ))}
        </span>
        <span>More</span>
      </div>

      {shown ? (
        <div
          role="status"
          className="pointer-events-none absolute top-5 z-10 w-40 rounded-lg bg-background-base px-2.5 py-2 text-[11px] ring-1 ring-stroke shadow-[0_6px_20px_-8px_rgb(0_0_0/0.5)]"
          style={tooltipLeft ? { left: 0 } : { right: 0 }}
        >
          <p className="font-medium text-content">{dayDateLabel(shown.date)}</p>
          {dayBreakdown(shown).map(([name, value]) => (
            <p
              key={name}
              className="mt-0.5 flex justify-between gap-2 text-content/65"
            >
              <span>{name}</span>
              <span className="tabular-nums text-content/85">{value}</span>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

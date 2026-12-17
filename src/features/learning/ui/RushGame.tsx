import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { recordCard, recordRush } from "../model/progress";
import type { PacksSnapshot } from "../model/types";
import { CompanionPeek } from "./buddy/Buddy";
import { ignoreStudyShortcut } from "./index";
import { PixelSprite } from "./PixelSprite";
import {
  advanceRound, dropFraction, LIVES, patternDeck, ROUND_MS, startRound, type Round,
} from "./patternRush";

export function RushGame({ snapshot, rushBest, active = true, compact = false }: {
  snapshot: PacksSnapshot;
  rushBest: number;
  active?: boolean;
  compact?: boolean;
})
{
  const { packs, status, folder } = snapshot;
  const deck = useMemo(() => patternDeck(packs), [packs]);
  return (
    <RushBoard key={folder} active={active} compact={compact}
      deck={deck} loading={status === "loading"} rushBest={rushBest} />
  );
}

function RushBoard({ active, compact, deck, loading, rushBest }: {
  active: boolean;
  compact: boolean;
  deck: ReturnType<typeof patternDeck>;
  loading: boolean;
  rushBest: number;
})
{
  const [round, setRound] = useState<Round>();
  const [now, setNow] = useState(0);
  const live = useRef<Round | undefined>(undefined);
  const pausedAt = useRef<number | undefined>(undefined);
  const playing = round && !round.over;

  function start()
  {
    const time = performance.now();
    pausedAt.current = undefined;
    live.current = startRound(deck, time, Math.random);
    setNow(time);
    setRound(live.current);
  }

  // Input and timer events share one cursor. Never write progress in a React
  // state updater, which Strict Mode can replay.
  const advance = useCallback((lane?: number) => {
    const current = live.current;
    if (!active || pausedAt.current != null || !current || current.over) {
      return;
    }
    const time = performance.now();
    const next = advanceRound(current, time, Math.random, lane);
    live.current = next;
    setNow(time);
    setRound(next);
    for (const problem of next.misses.slice(current.misses.length)) {
      recordCard(problem.pack, problem.card, "missed");
    }
    if (next.over) {
      recordRush(next.score, next.correct, next.misses.length);
    }
  }, [active]);

  useEffect(() => {
    if (!playing || !active) {
      return;
    }
    if (pausedAt.current != null && live.current) {
      const pause = performance.now() - pausedAt.current;
      const { started, dropped } = live.current;
      live.current = { ...live.current, started: started + pause, dropped: dropped + pause };
      pausedAt.current = undefined;
      advance();
    }
    const timer = window.setInterval(() => advance(), 100);
    function onKey(event: KeyboardEvent)
    {
      if (!ignoreStudyShortcut(event, compact) && /^[1-4]$/.test(event.key)) {
        event.preventDefault();
        advance(Number(event.key) - 1);
      }
    }
    window.addEventListener("keydown", onKey);
    return () => {
      window.clearInterval(timer);
      window.removeEventListener("keydown", onKey);
      if (live.current && !live.current.over) {
        // Save elapsed play time while the tab is hidden.
        pausedAt.current = performance.now();
      }
    };
  }, [active, advance, compact, playing]);

  const lanes = playing ? round.lanes.length : Math.min(deck.size, 4);
  const lives = LIVES - (round?.misses.length ?? 0);
  const drop = round ? Math.floor(dropFraction(round, now) * 10) * 10 : 0;
  const canPlay = deck.size >= 2;
  return (
    <div className="relative flex-1 overflow-auto overscroll-contain">
      <div className={`mx-auto max-w-[540px] px-4 pt-4 text-sm ${compact ? "pb-4" : "pb-40"}`}>
        <header className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
          <h2 className="font-semibold">Pattern Rush</h2>
          {!compact && <span className="text-xs text-content/55">Your agents keep working</span>}
        </header>
        <div className="rush-board relative flex flex-col overflow-hidden rounded-xl border border-stroke p-2">
          {round && playing ? (
            <>
              <div className="flex items-center justify-between gap-2 px-1 font-mono tabular-nums">
                <span>{Math.ceil((round.started + ROUND_MS - now) / 1000)}s</span>
                <span aria-label={`${lives} lives`} className="text-rose-500">
                  {"♥".repeat(lives)}{"♡".repeat(LIVES - lives)}
                </span>
                <span>×{Math.max(1, Math.min(round.combo, 5))}</span>
                <strong className="text-[22px] text-yellow-700 dark:text-skill">{round.score.toLocaleString()}</strong>
              </div>
              <div className="relative my-2 flex-1">
                <PixelSprite name="a" px={3} color="var(--color-skill)" className="absolute bottom-1 left-2" />
                <div
                  className="rush-drop"
                  style={{ top: `${drop}%`, transform: `translateY(-${drop}%)` }}
                >
                  <div className="mb-1 font-mono text-[10px] font-semibold text-content/55">
                    WHICH PATTERN? · {Math.ceil((round.dropped + round.duration - now) / 1000)}s
                  </div>
                  {round.problems[round.current].prompt}
                </div>
              </div>
              <div className={`grid gap-1.5 ${compact ? "grid-cols-2" : "auto-cols-fr grid-flow-col"}`}>
                {round.lanes.map((name, i) => (
                  <button
                    type="button"
                    key={name}
                    className="rush-lane"
                    disabled={!active}
                    aria-keyshortcuts={String(i + 1)}
                    data-hit={round.last?.lane === i && now - round.last.at < 400
                      ? (round.last.right ? "right" : "wrong") : undefined}
                    onClick={() => advance(i)}
                  >
                    <span className="block font-mono opacity-70">{i + 1}</span>
                    {name}
                  </button>
                ))}
              </div>
            </>
          ) : (
            <div className="m-auto flex max-w-xs flex-col items-center gap-4 text-center">
              <PixelSprite name="a" px={5} color="var(--color-skill)" />
              {round && <strong className="font-mono text-3xl text-yellow-700 dark:text-skill">Score {round.score.toLocaleString()}</strong>}
              {canPlay || round ? (
                <p className="text-content/65">Best {Math.max(rushBest, round?.score ?? 0).toLocaleString()}</p>
              ) : null}
              {canPlay ? (
                <>
                  {!round && <p>3 lives · 60 seconds</p>}
                  <button className="learn-primary" onClick={start}>{round ? "Play again" : "Start round"}</button>
                </>
              ) : (
                <p>{loading ? "Refreshing" : "Add a course with 'Which pattern?' cards to play."}</p>
              )}
            </div>
          )}
        </div>
        {(canPlay || playing) && (
          <p className="mt-2.5 text-xs text-content/60">Send each problem to the pattern that solves it. Keys 1 to {lanes}.</p>
        )}
      </div>
      {canPlay && !compact && (
        <CompanionPeek
          side="right"
          size={92}
          lines={[round?.over ? "one more round? ._." : "your agents keep working ._."]}
        />
      )}
    </div>
  );
}

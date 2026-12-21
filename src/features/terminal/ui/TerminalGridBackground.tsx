import { useEffect, useRef, useState } from "react";
import { usePowerSaving } from "../../power/model/powerMode";
import { ARCADE_MODES, type ArcadeMode } from "../arcade/gridArcade";
import { GRID_GAMES, SLIDE_HOLD_MS, stepSlider } from "../arcade/gridGames";
import { ArcadeCanvas, INITIAL_STATS } from "./ArcadeCanvas";

export function TerminalGridBackground() {
  const rootRef = useRef<HTMLDivElement>(null);
  const [playing, setPlaying] = useState(false);
  const saving = usePowerSaving();
  const [{ score, lives, over }, setStats] = useState(INITIAL_STATS);
  const [mode, setMode] = useState<ArcadeMode>("mid");
  const [slide, setSlide] = useState<{ index: number; dir: 1 | -1 }>({
    index: 0,
    dir: 1,
  });
  const [hovered, setHovered] = useState(false);

  const game = GRID_GAMES[slide.index];

  const takeControl = () => {
    setStats(INITIAL_STATS);
    setPlaying(true);
  };

  const showGame = (next: number) => {
    if (next === slide.index) return;
    setSlide({ index: next, dir: next > slide.index ? 1 : -1 });
  };

  useEffect(() => {
    // Power saving leaves the slider on its current game.
    if (playing || hovered || saving || GRID_GAMES.length < 2) return;

    const id = window.setInterval(() => {
      // A background tab has no layout box; don't re-render it to slide.
      if (document.hidden || !rootRef.current?.offsetParent) return;
      setSlide((current) =>
        stepSlider(current.index, current.dir, GRID_GAMES.length),
      );
    }, SLIDE_HOLD_MS);
    return () => window.clearInterval(id);
  }, [playing, hovered, saving, slide.index]);

  useEffect(() => {
    if (!playing) return;

    const root = rootRef.current;
    root?.focus();
    const onWheel = (event: WheelEvent) => event.preventDefault();
    root?.addEventListener("wheel", onWheel, { passive: false });

    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape" || event.metaKey || event.ctrlKey ||
        event.altKey || event.isComposing || !root?.contains(document.activeElement)) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      setPlaying(false);
    };

    window.addEventListener("keydown", onKey, true);
    return () => {
      window.removeEventListener("keydown", onKey, true);
      root?.removeEventListener("wheel", onWheel);
    };
  }, [playing]);

  return (
    <div
      ref={rootRef}
      tabIndex={playing ? 0 : -1}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
      onMouseDown={() => {
        if (playing) rootRef.current?.focus();
      }}
      aria-label={playing ? game.playLabel : undefined}
      className={
        playing
          ? "absolute inset-0 z-20 overflow-hidden bg-background-base outline-none"
          : "group pointer-events-auto absolute inset-x-0 top-0 z-0 h-48"
      }
    >
      <div
        className={
          playing
            ? "absolute inset-0 overflow-hidden"
            : "absolute inset-0 overflow-hidden [mask-image:linear-gradient(to_bottom,#000_65%,transparent_100%)]"
        }
      >
        <div
          className={`flex h-full motion-reduce:transition-none ${
            playing ? "" : "transition-transform duration-700 ease-in-out"
          }`}
          style={{ transform: `translateX(-${slide.index * 100}%)` }}
        >
          {GRID_GAMES.map((item, i) => (
            <div
              key={item.id}
              className="relative h-full w-full min-w-full shrink-0"
            >
              <ArcadeCanvas
                game={item}
                active={i === slide.index}
                playing={playing}
                saving={saving}
                mode={mode}
                controls={rootRef}
                onStats={setStats}
              />
            </div>
          ))}
        </div>
      </div>

      {playing ? (
        <div className="pointer-events-none absolute inset-x-0 top-0 z-10 grid grid-cols-3 items-center px-3 py-2 font-mono text-[11px] tracking-[0.14em] text-content/50">
          <span>
            score {score}
            {game.lives ? (
              <span className="ml-3 text-content/35">
                {over ? "game over" : "•".repeat(lives)}
              </span>
            ) : null}
            {game.hasAction && over && (
              <span className="ml-3 text-content/70">game over · space to retry</span>
            )}
          </span>
          <div className="pointer-events-auto flex justify-center gap-1">
            {ARCADE_MODES.map((id) => {
              const on = mode === id;
              return (
                <button
                  key={id}
                  type="button"
                  tabIndex={-1}
                  aria-pressed={on}
                  onMouseDown={(event) => event.preventDefault()}
                  onClick={() => setMode(id)}
                  className={`cursor-pointer border px-2 py-1 ${
                    on
                      ? "border-content/40 bg-content/10 text-content"
                      : "border-content/10 text-content/40 hover:border-content/25 hover:text-content/70"
                  }`}
                >
                  {id}
                </button>
              );
            })}
          </div>
          <div className="flex justify-end">
            <button
              type="button"
              tabIndex={-1}
              onClick={() => setPlaying(false)}
              className="pointer-events-auto cursor-pointer border border-content/20 bg-background-base/70 px-2 py-1 text-content/70 hover:border-content/40 hover:text-content"
            >
              <span className="text-content/35">[</span> release{" "}
              <span className="text-content/35">]</span>
            </button>
          </div>
        </div>
      ) : (
        <>
          <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center opacity-0 transition-opacity duration-200 group-hover:opacity-100">
            <button
              type="button"
              tabIndex={-1}
              onMouseDown={(event) => event.preventDefault()}
              onClick={takeControl}
              className="pointer-events-none flex cursor-pointer items-center gap-2 border border-content/25 bg-background-base/80 px-3 py-1.5 font-mono text-[11px] tracking-[0.16em] text-content/85 shadow-lg backdrop-blur-sm group-hover:pointer-events-auto hover:border-content/45 hover:bg-content/10 hover:text-content"
            >
              <span className="text-content/40">[</span>
              take control
              <span className="text-content/25">·</span>
              <span className="lowercase">{game.label}</span>
              <span
                className="inline-block h-3 w-1.5 bg-content/75 motion-safe:group-hover:animate-pulse"
                aria-hidden
              />
              <span className="text-content/40">]</span>
            </button>
          </div>
          {GRID_GAMES.length > 1 ? (
            <div className="pointer-events-none absolute inset-x-0 bottom-1.5 z-10 flex justify-center">
              {GRID_GAMES.map((item, i) => {
                const on = i === slide.index;
                return (
                  <button
                    key={item.id}
                    type="button"
                    tabIndex={-1}
                    aria-label={item.label}
                    aria-pressed={on}
                    onMouseDown={(event) => event.preventDefault()}
                    onClick={() => showGame(i)}
                    className="pointer-events-auto flex h-4 w-4 cursor-pointer items-center justify-center"
                  >
                    <span
                      className={`block h-1.5 w-1.5 ${
                        on
                          ? "bg-content/45"
                          : "bg-content/15 hover:bg-content/30"
                      }`}
                    />
                  </button>
                );
              })}
            </div>
          ) : null}
        </>
      )}
    </div>
  );
}

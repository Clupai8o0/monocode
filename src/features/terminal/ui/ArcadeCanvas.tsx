import { useEffect, useRef, useState, type RefObject } from "react";
import type { ArcadeMode, GridArcade } from "../arcade/gridArcade";
import type { GridGame } from "../arcade/gridGames";
import { listenForArcadeKeys } from "./arcadeKeys";
import { createArcadePainter } from "./arcadePainter";

const FRAME_MS = 33;

export type ArcadeStats = { score: number; lives: number; over: boolean };
export const INITIAL_STATS: ArcadeStats = { score: 0, lives: 0, over: false };

type Props = {
  game: GridGame;
  active: boolean;
  playing: boolean;
  controls: RefObject<HTMLElement | null>;
  onStats: (stats: ArcadeStats) => void;
  mode?: ArcadeMode;
  saving?: boolean;
};

/** Inactive slides retain their last frame, with no game or animation loop. */
export function ArcadeCanvas({
  game, active, playing, controls, onStats, mode = "mid", saving = false,
}: Props) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const arcadeRef = useRef<GridArcade | null>(null);
  const keysRef = useRef<ReturnType<typeof listenForArcadeKeys> | null>(null);
  const startRef = useRef<(() => void) | null>(null);
  const [failed, setFailed] = useState(false);
  const still = saving && !playing;
  const stillRef = useRef(still);
  const modeRef = useRef(mode);

  useEffect(() => {
    modeRef.current = mode;
    arcadeRef.current?.setMode(mode);
  }, [mode]);

  useEffect(() => {
    stillRef.current = still;
    startRef.current?.();
  }, [still]);

  useEffect(() => {
    if (!active || !playing || !controls.current) return;
    const keys = listenForArcadeKeys(controls.current);
    keysRef.current = keys;
    const arcade = arcadeRef.current;
    if (arcade) {
      arcade.takeControl();
      keys.connect(arcade);
    }
    return () => {
      keys.dispose();
      keysRef.current = null;
      arcadeRef.current?.releaseControl();
    };
  }, [active, playing, controls]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!active || !canvas) return;
    setFailed(false);
    let disposed = false;
    let loading = false;
    let painter: ReturnType<typeof createArcadePainter> | undefined;
    let visible = false;
    let raf = 0;
    let lastFrame = 0;
    let stats: ArcadeStats | undefined;

    function draw(time: number) {
      raf = 0;
      const arcade = arcadeRef.current;
      if (!arcade || !painter || !visible || document.hidden) return;
      const still = stillRef.current;
      if (!still) raf = requestAnimationFrame(draw);
      if (!still && lastFrame && time - lastFrame < FRAME_MS) return;
      arcade.step(lastFrame && !still ? time - lastFrame : FRAME_MS);
      lastFrame = time;
      painter.paint();

      if (!arcade.controlled()) {
        stats = undefined;
        return;
      }
      const score = arcade.score();
      const lives = arcade.lives();
      const over = arcade.gameOver();
      if (!stats || score !== stats.score || lives !== stats.lives || over !== stats.over) {
        stats = { score, lives, over };
        onStats(stats);
      }
    }

    const start = () => {
      if (raf || !visible || !painter || document.hidden) return;
      lastFrame = 0;
      raf = requestAnimationFrame(draw);
    };
    startRef.current = start;

    const layout = () => {
      const { width, height } = canvas.getBoundingClientRect();
      visible = width > 0 && height > 0 && !document.hidden;
      if (!visible) {
        // A suspended frame must not advance the game by the time spent away.
        cancelAnimationFrame(raf);
        raf = 0;
        return;
      }
      if (painter) {
        painter.resize(width, height);
        start();
        return;
      }
      if (loading) return;
      const ctx = canvas.getContext("2d");
      if (!ctx) return;
      loading = true;
      void game.load().then((create) => {
        if (disposed) return;
        const arcade = create();
        arcadeRef.current = arcade;
        arcade.setMode(modeRef.current);
        painter = createArcadePainter(canvas, ctx, arcade, game.idleDim);
        layout();
        if (keysRef.current) {
          arcade.takeControl();
          keysRef.current.connect(arcade);
        }
      }).catch(() => {
        if (!disposed) setFailed(true);
      });
    };

    layout();
    const resize = new ResizeObserver(layout);
    resize.observe(canvas);
    document.addEventListener("visibilitychange", layout);
    const theme = new MutationObserver(() => {
      painter?.updateTheme();
      start();
    });
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ["style", "class"],
    });

    return () => {
      disposed = true;
      cancelAnimationFrame(raf);
      resize.disconnect();
      theme.disconnect();
      document.removeEventListener("visibilitychange", layout);
      arcadeRef.current = null;
      startRef.current = null;
    };
  }, [active, game, onStats]);

  return (
    <>
      <canvas ref={canvasRef} className="absolute inset-0 h-full w-full" aria-hidden />
      {active && playing && failed && (
        <p role="alert" className="absolute inset-0 grid place-items-center text-sm text-content/70">
          Couldn’t load {game.label}. Reopen to retry.
        </p>
      )}
    </>
  );
}

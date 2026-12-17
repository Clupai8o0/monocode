import { useEffect, useRef, useState, type CSSProperties } from "react";
import { useLearnSettings } from "../../model/learnSettings";
import type { BuddyMood, BuddyStyle, Hat } from "../../model/types";
import { useGaze, useReducedMotion } from "./motion";
import { Pet, usePet } from "./Pet";
import { PixelBlob } from "./PixelBlob";
import { resolveHemisphere, seasonalHat } from "./seasons";
import { SmoothBlob } from "./SmoothBlob";
import "../art.css";

export type BuddyProps = {
  /** "smooth" = the clupai blob; "pixel" = samridhlimbu PixelMascot rules. */
  look?: BuddyStyle;
  /** Rendered width in px. Default 56. */
  size?: number;
  mood?: BuddyMood;
  hat?: Hat | null;
  /** Speech bubble text, typed out letter by letter. */
  say?: string;
  /** Wait before the bubble starts typing. */
  sayDelayMs?: number;
  /** Rise up from the bottom edge of the nearest positioned parent. */
  peek?: boolean;
  /** Which corner the peek sits in. Default "right". */
  side?: "left" | "right";
  className?: string;
};

/**
 * The companion. Blinks, bobs and follows the pointer with its eyes; a
 * click gives the pet-pet hand with hearts. prefers-reduced-motion turns
 * every animation off and shows the bubble text at once. aria-hidden art,
 * the bubble is a role="status" live region.
 */
export function Buddy(props: BuddyProps) {
  return <BuddyArt {...props} />;
}

function BuddyArt({
  look = "smooth", size = 56, mood = "happy", hat, say, sayDelayMs,
  peek = false, side = "right", className, temporary = false,
}: BuddyProps & { temporary?: boolean }) {
  const ref = useRef<HTMLSpanElement>(null);
  const still = useReducedMotion();
  const { pet, petting, press } = usePet(still);
  const pixel = look === "pixel";
  const gaze = useGaze(ref, still || petting, pixel);
  const Blob = pixel ? PixelBlob : SmoothBlob;
  const cap = hat && hat !== "shades";
  const delay = sayDelayMs ?? (peek ? 1100 : 0);
  const bottom = size * (petting ? 1.27 : cap ? 0.68 : 0.4) + 12;

  return (
    <span
      className={`learn-buddy ${className ?? ""}`}
      data-side={peek ? side : "inline"}
      data-look={look}
      style={{ "--buddy-width": `${size}px` } as CSSProperties}
    >
      <span className="learn-buddy-art" ref={ref} style={{ width: size }}>
        <svg
          aria-hidden="true"
          viewBox="0 0 36 38"
          width={size * 36 / 30}
          height={size * 38 / 30}
          shapeRendering={pixel ? "crispEdges" : undefined}
          className={pixel ? "learn-pixel" : undefined}
          onClick={pet}
        >
          <g className="learn-rise">
            <g className={petting ? undefined : "learn-bob"}>
              <Blob gaze={gaze} mood={petting ? "happy" : mood} hat={hat} petting={petting} press={press} />
              {petting && <Pet press={press} hat={hat} />}
            </g>
          </g>
        </svg>
      </span>
      {say && (
        <span className="learn-speech" style={{ bottom }}>
          <Bubble key={`${say}:${temporary}`} text={say} delay={delay} still={still} temporary={temporary} />
        </span>
      )}
    </span>
  );
}

function Bubble({ text, delay, still, temporary }: {
  text: string;
  delay: number;
  still: boolean;
  temporary: boolean;
}) {
  const [typed, setTyped] = useState("");
  const [expired, setExpired] = useState(false);
  const started = still || typed.length > 0;
  useEffect(() => {
    if (temporary && started) {
      const timer = window.setTimeout(() => setExpired(true), 6000);
      return () => window.clearTimeout(timer);
    }
  }, [temporary, started]);

  useEffect(() => {
    if (still || expired) {
      return;
    }
    const letters = Array.from(text);
    let length = 0;
    let timer: number;
    function typeNext() {
      setTyped(letters.slice(0, ++length).join(""));
      if (length < letters.length) {
        timer = window.setTimeout(typeNext, 35);
      }
    }
    timer = window.setTimeout(typeNext, delay);
    return () => window.clearTimeout(timer);
  }, [text, delay, still, expired]);

  if (temporary && expired) {
    return null;
  }
  const line = still ? text : typed;
  return (
    <span role="status" aria-atomic="true" aria-busy={line !== text} className="learn-bubble">
      {line}
    </span>
  );
}

export type CompanionPeekProps = {
  /** Candidate lines; one is picked per mount. */
  lines: readonly string[];
  mood?: BuddyMood;
  side?: "left" | "right";
  size?: number;
  sayDelayMs?: number;
};

/**
 * Buddy as a peek, driven by learnSettings: hidden when companion is off,
 * look from companionStyle, hat from seasons when seasonal is on.
 * talk "often" always speaks; "sometimes" speaks on every other mount and
 * hides the bubble after 6 s; "quiet" never shows a bubble.
 */
export function CompanionPeek({ lines, ...props }: CompanionPeekProps) {
  const { companion, companionStyle, seasonal, hemisphere, talk } = useLearnSettings();
  const [pick] = useState(() => Math.random());
  const occasional = useOccasionalSpeech(companion && talk === "sometimes" && lines.length > 0);
  if (!companion) {
    return null;
  }
  const speak = talk === "often" || (talk === "sometimes" && occasional);
  return (
    <BuddyArt
      {...props}
      peek
      temporary={talk === "sometimes"}
      look={companionStyle}
      hat={seasonal ? seasonalHat(new Date(), resolveHemisphere(hemisphere)) : null}
      say={speak ? lines[Math.floor(pick * lines.length)] : undefined}
    />
  );
}

let speakNext = true;

function useOccasionalSpeech(enabled: boolean) {
  const [turn, setTurn] = useState(false);
  const mounted = useRef(false);
  useEffect(() => {
    // Only consume a turn on a committed mount, including in Strict Mode.
    if (enabled && !mounted.current) {
      mounted.current = true;
      setTurn(speakNext);
      speakNext = !speakNext;
    }
  }, [enabled]);
  return turn;
}

// CONTRACT STUB, piece B fills the bodies. Keep every export and signature.
import type { BuddyMood, BuddyStyle, Hat } from "../../model/types";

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
export function Buddy(_props: BuddyProps) {
  return null;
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
export function CompanionPeek(_props: CompanionPeekProps) {
  return null;
}

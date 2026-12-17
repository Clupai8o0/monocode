import type { BuddyMood, Hat } from "../../model/types";

export type Gaze = { x: number; y: number };

export type Face = {
  gaze: Gaze;
  mood: BuddyMood;
  hat?: Hat | null;
  petting: boolean;
  press: number;
};

export const BLUE = "#4da3ff";
export const INK = "#070707";
export const HEART = "#ff79b8";

// Both styles share the 36×38 pet canvas. The bottom edge crops the body.
export const CX = 18;
export const RX = 15;
export const RY = 14;
export const HEAD_TOP = 26;

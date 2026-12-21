import { describe, expect, it } from "vitest";
import {
  MOVER_VALUE,
  PERFECT_BONUS,
  SLIDE_SPEED,
  createStackArcade,
} from "./stackArcade";
import { seeded } from "../seeded";

const COLS = 60;
const ROWS = 30;

function mover(arcade: ReturnType<typeof createStackArcade>) {
  const out = new Float32Array(COLS * ROWS);
  arcade.stamp(out, COLS, ROWS);
  let left = Infinity;
  let right = -1;
  for (let i = 0; i < out.length; i++) {
    if (Math.abs(out[i]! - MOVER_VALUE) < 1e-6) {
      const x = i % COLS;
      left = Math.min(left, x);
      right = Math.max(right, x);
    }
  }
  return right < 0 ? null : { x: left, w: right - left + 1 };
}

function start() {
  const arcade = createStackArcade(seeded(3));
  arcade.resize(COLS, ROWS);
  arcade.takeControl();
  // Let the boot fade finish so the stamp is at full brightness.
  arcade.step(500);
  return arcade;
}

function slideTo(arcade: ReturnType<typeof createStackArcade>, x: number) {
  for (let i = 0; i < 2000; i++) {
    const m = mover(arcade);
    if (m && m.x === x) {
      return;
    }
    arcade.step(16);
  }
  throw new Error(`block never reached ${x}`);
}

function dropAt(arcade: ReturnType<typeof createStackArcade>, x: number) {
  slideTo(arcade, x);
  arcade.action?.();
}

describe("stack tower", () => {
  it("cuts the overhang so the next block is as wide as what landed", () => {
    const arcade = start();
    const first = mover(arcade)!;
    // The base is centred; land the block 4 cells to its right.
    const base = Math.floor((COLS - first.w) / 2);
    dropAt(arcade, base + 4);
    expect(mover(arcade)!.w).toBe(first.w - 4);
    expect(arcade.score()).toBe(1);
  });

  it("keeps the tower, score and moving block when the board shrinks", () => {
    const arcade = start();
    const first = mover(arcade)!;
    dropAt(arcade, Math.floor((COLS - first.w) / 2) + 4);
    const cols = 30;
    const rows = 24;
    arcade.resize(cols, rows);
    expect(arcade.score()).toBe(1);
    const out = new Float32Array(cols * rows);
    arcade.stamp(out, cols, rows);
    const cells = (value: number) => out.filter(cell => Math.abs(cell - value) < 1e-6).length;
    // Two rows per block at this height, with the overhang still cut off.
    expect(cells(0.55)).toBe(first.w * 2);
    expect(cells(0.75)).toBe((first.w - 4) * 2);
    expect(cells(MOVER_VALUE)).toBe((first.w - 4) * 2);
  });

  it("keeps the width and scores a bonus on a perfect drop", () => {
    const arcade = start();
    const first = mover(arcade)!;
    const base = Math.floor((COLS - first.w) / 2);
    dropAt(arcade, base + 1);
    expect(mover(arcade)!.w).toBe(first.w);
    expect(arcade.score()).toBe(1 + PERFECT_BONUS);
  });

  it("ends the game when a block misses entirely, and Space retries after a delay", () => {
    const arcade = start();
    const first = mover(arcade)!;
    const base = Math.floor((COLS - first.w) / 2);
    dropAt(arcade, base + first.w + 2);
    expect(arcade.gameOver()).toBe(true);
    // Too soon to retry.
    arcade.action?.();
    expect(arcade.gameOver()).toBe(true);
    for (let t = 0; t < 1000; t += 16) arcade.step(16);
    arcade.action?.();
    expect(arcade.gameOver()).toBe(false);
    expect(arcade.score()).toBe(0);
  });

  it("drops once per Down/S press, even through repeats and unrelated key releases", () => {
    const arcade = start();
    const base = Math.floor((COLS - mover(arcade)!.w) / 2);
    slideTo(arcade, base);
    arcade.steer(0, 1);
    expect(arcade.score()).toBe(1 + PERFECT_BONUS);
    arcade.steerEnd?.(1, 0);
    for (let i = 0; i < 12; i++) {
      arcade.step(32);
      arcade.steer(0, 1);
    }
    expect(arcade.gameOver()).toBe(false);
    expect(arcade.score()).toBe(1 + PERFECT_BONUS);
    arcade.steerEnd?.(0, 1);
    arcade.steer(0, 1);
    expect(arcade.score()).toBe(2 + PERFECT_BONUS);
  });

  it("releasing S does not release a held Down arrow", () => {
    const arcade = start();
    const base = Math.floor((COLS - mover(arcade)!.w) / 2);
    slideTo(arcade, base);
    arcade.steer(0, 1, "ArrowDown");
    slideTo(arcade, base);
    arcade.steer(0, 1, "s");
    arcade.steerEnd?.(0, 1, "s");
    arcade.steer(0, 1, "ArrowDown");
    expect(arcade.score()).toBe(2 * (1 + PERFECT_BONUS));
    expect(arcade.gameOver()).toBe(false);
  });

  it("carries a layer's colour from the slider to the tower and falling pieces", () => {
    const arcade = start();
    const colours = new Uint8Array(COLS * ROWS);
    const stamp = () => {
      colours.fill(0);
      arcade.stamp(new Float32Array(colours.length), COLS, ROWS, colours);
    };
    const at = (x: number, y: number) => colours[y * COLS + x];
    stamp();
    const base = at(30, 26);
    const moving = at(mover(arcade)!.x, 23);
    dropAt(arcade, 25);
    arcade.step(120);
    arcade.step(120);
    stamp();
    const next = at(mover(arcade)!.x, 20);
    expect(new Set([0, base, moving, next]).size).toBe(4);
    expect(at(30, 26)).toBe(base);
    expect(at(30, 23)).toBe(moving);
    expect(at(41, 26)).toBe(moving);
    for (const light of [true, false]) {
      const palette = arcade.palette!(light);
      expect(new Set([base, moving, next].map(i => palette[i - 1])).size).toBe(3);
    }
  });

  it("slides faster on harder modes", () => {
    expect(SLIDE_SPEED.low).toBeLessThan(SLIDE_SPEED.mid);
    expect(SLIDE_SPEED.mid).toBeLessThan(SLIDE_SPEED.hard);
  });

  it("idles without ending and stays inside the band's top rows", () => {
    for (const seed of [1, 2, 3, 4]) {
      const arcade = createStackArcade(seeded(seed));
      arcade.resize(COLS, ROWS);
      for (let t = 0; t < 90_000; t += 33) {
        arcade.step(33);
        expect(arcade.gameOver()).toBe(false);
      }
      const out = new Float32Array(COLS * ROWS);
      arcade.stamp(out, COLS, ROWS);
      const lowest = Math.max(
        ...Array.from(out, (v, i) => (v > 0 ? Math.floor(i / COLS) : -1)),
      );
      expect(lowest).toBeLessThan(Math.floor(ROWS * 0.62));
    }
  });
});

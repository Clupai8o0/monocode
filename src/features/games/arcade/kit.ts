/** Fork: small helpers the panel's grid games share. */

export const BOOT_FADE_MS = 420;

/** Idle boards keep to the band's unmasked top; a player gets every row. */
export const IDLE_ROWS = 0.62;

export type Random = () => number;

export function clamp(value: number, min: number, max: number) {
  return Math.max(min, Math.min(max, value));
}

export function light(
  out: Float32Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
  value: number,
  colours?: Uint8Array,
  colour = 0,
) {
  if (x < 0 || y < 0 || x >= cols || y >= rows) return;
  const index = y * cols + x;
  if (out[index] < value) {
    out[index] = value;
    if (colours) colours[index] = colour;
  }
}

export function lightRect(
  out: Float32Array,
  cols: number,
  rows: number,
  x: number,
  y: number,
  width: number,
  height: number,
  value: number,
  colours?: Uint8Array,
  colour = 0,
) {
  for (let py = y; py < y + height; py++) {
    for (let px = x; px < x + width; px++) {
      light(out, cols, rows, px, py, value, colours, colour);
    }
  }
}

export function fadeOut(out: Float32Array, alpha: number) {
  if (alpha >= 0.999) return;
  for (let i = 0; i < out.length; i++) out[i] *= alpha;
}

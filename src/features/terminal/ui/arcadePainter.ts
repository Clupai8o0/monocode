import { HARNESS_ICONS, MONOCHROME_HARNESSES } from "../../sessions/ui/HarnessIcon";
import { MASCOT_GRID, PROJECT_MASCOTS } from "../../projects/model/projectMascots";
import { drawSpeechBubble } from "../../sessions/model/speechBubble";
import type { ArcadeSprite, GridArcade } from "../arcade/gridArcade";

const CELL = 6;
const GAP = 1;
const PITCH = CELL + GAP;
const BORDER_OPACITY = 0.06;
const PEAK_OPACITY = 0.72;
const LOGO_OPACITY = 0.7;
const BUBBLE_OPACITY = 0.9;
const PAC_OPACITY = 0.92;
const GHOST_OPACITY = 0.8;
/** Sprites sit inside their corridor rather than spilling over the walls. */
const SPRITE_SCALE = 0.8;
/** How hard the bubble chases its speaker; sprites move cell by cell. */
const BUBBLE_EASE = 0.2;

/**
 * Mascot art, traced once over its 8×8 box so each frame is a single fill.
 * Traced on first paint rather than at import, so nothing needs a canvas
 * around just to pull this module in.
 */
const mascotPaths = new Map<string, { rest: Path2D; talk: Path2D }>();

function mascotArt(name: string) {
  const cached = mascotPaths.get(name);
  if (cached) return cached;
  const mascot = PROJECT_MASCOTS.find((it) => it.name === name);
  if (!mascot) return null;
  const art = {
    rest: new Path2D(mascot.restPath),
    talk: new Path2D(mascot.talkPath),
  };
  mascotPaths.set(name, art);
  return art;
}

function parseRgb(value: string, fallback: string) {
  const match = value.match(/\d+/g);
  if (!match || match.length < 3) return fallback;
  return `${match[0]}, ${match[1]}, ${match[2]}`;
}

function parseContentRgb() {
  return parseRgb(getComputedStyle(document.body).color, "235, 238, 241");
}

function parseSurfaceRgb() {
  return parseRgb(
    getComputedStyle(document.body).backgroundColor,
    "20, 22, 25",
  );
}

/** A wedge-mouthed circle facing its heading; `mouth` 1 closes it out entirely. */
function drawPacman(
  ctx: CanvasRenderingContext2D,
  sprite: ArcadeSprite,
  fill: string,
) {
  const px = sprite.cx * PITCH + CELL / 2;
  const py = sprite.cy * PITCH + CELL / 2;
  const radius = (sprite.size * PITCH * SPRITE_SCALE) / 2;
  const facing = Math.atan2(sprite.dy, sprite.dx);
  const mouth = sprite.mouth * Math.PI;

  ctx.fillStyle = fill;
  ctx.beginPath();
  if (mouth <= 0.01) {
    ctx.arc(px, py, radius, 0, Math.PI * 2);
  } else {
    ctx.moveTo(px, py);
    ctx.arc(px, py, radius, facing + mouth, facing - mouth + Math.PI * 2);
    ctx.closePath();
  }
  ctx.fill();
}

/** The mascot's own pixel art, scaled up out of its 8×8 box. */
function drawGhost(
  ctx: CanvasRenderingContext2D,
  sprite: ArcadeSprite,
  fill: string,
) {
  const span = sprite.size * PITCH * SPRITE_SCALE;
  const left = sprite.cx * PITCH + CELL / 2 - span / 2;
  const top = sprite.cy * PITCH + CELL / 2 - span / 2;
  const unit = span / MASCOT_GRID;

  ctx.fillStyle = fill;
  if (sprite.eyes) {
    // Eaten: only the eyes float home, leaning the way they're headed.
    const lean = {
      x: Math.sign(sprite.dx) * unit * 0.6,
      y: Math.sign(sprite.dy) * unit * 0.6,
    };
    for (const offset of [2, 5]) {
      ctx.fillRect(
        left + offset * unit + lean.x,
        top + 3 * unit + lean.y,
        unit,
        unit * 1.5,
      );
    }
    return;
  }

  const art = sprite.mascot ? mascotArt(sprite.mascot) : null;
  if (!art) return;
  ctx.save();
  ctx.translate(left, top);
  ctx.scale(unit, unit);
  ctx.fill(sprite.frame === "talk" ? art.talk : art.rest);
  ctx.restore();
}

const logos = new Map<string, HTMLImageElement>();

function getLogo(harness: keyof typeof HARNESS_ICONS) {
  let image = logos.get(harness);
  if (!image) {
    image = new Image();
    image.src = HARNESS_ICONS[harness];
    logos.set(harness, image);
  }
  return image;
}

export function createArcadePainter(
  canvas: HTMLCanvasElement,
  ctx: CanvasRenderingContext2D,
  arcade: GridArcade,
  idleDim: number,
) {
  let bubbleAt: { x: number; y: number } | null = null;
  const tintCanvas = document.createElement("canvas");
  const tintCtx = tintCanvas.getContext("2d");
  // The cell outlines never move, so they're stroked once here and
  // blitted each frame instead of thousands of strokeRects per paint.
  const gridCanvas = document.createElement("canvas");
  const gridCtx = gridCanvas.getContext("2d");
  let cols = 0;
  let rows = 0;
  let width = 0;
  let height = 0;
  let stamp = new Float32Array(0);
  const getPalette = () => arcade.palette?.(document.documentElement.classList.contains("theme-light"));
  let palette = getPalette();
  let colours: Uint8Array | undefined;
  let rgb = parseContentRgb();
  let surfaceRgb = parseSurfaceRgb();

  const drawGrid = () => {
    if (!gridCtx || width <= 0 || height <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    gridCanvas.width = Math.floor(width * dpr);
    gridCanvas.height = Math.floor(height * dpr);
    gridCtx.setTransform(dpr, 0, 0, dpr, 0, 0);
    gridCtx.lineWidth = 1;
    gridCtx.strokeStyle = `rgba(${rgb}, ${BORDER_OPACITY})`;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        gridCtx.strokeRect(
          x * PITCH + 0.5,
          y * PITCH + 0.5,
          CELL - 1,
          CELL - 1,
        );
      }
    }
  };

  const resize = (w: number, h: number) => {
    const dpr = window.devicePixelRatio || 1;
    width = w;
    height = h;
    cols = Math.ceil(width / PITCH);
    rows = Math.ceil(height / PITCH);
    canvas.width = Math.floor(width * dpr);
    canvas.height = Math.floor(height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    arcade.resize(cols, rows);
    drawGrid();
  };

  const updateTheme = () => {
    palette = getPalette();
    rgb = parseContentRgb();
    surfaceRgb = parseSurfaceRgb();
    drawGrid();
  };

  const paint = () => {
    const dim = arcade.controlled() ? 1 : idleDim;
    if (stamp.length === cols * rows) stamp.fill(0);
    else stamp = new Float32Array(cols * rows);
    if (palette) {
      if (colours?.length === stamp.length) colours.fill(0);
      else colours = new Uint8Array(stamp.length);
    }
    arcade.stamp(stamp, cols, rows, colours);

    const fade = arcade.fade();
    ctx.clearRect(0, 0, width, height);

    const peak = PEAK_OPACITY * dim;
    for (let y = 0; y < rows; y++) {
      for (let x = 0; x < cols; x++) {
        const index = y * cols + x;
        const fillOpacity = stamp[index] * peak;
        if (fillOpacity > 0.02) {
          const colour = colours && palette?.[colours[index] - 1];
          if (colour) {
            ctx.fillStyle = colour;
            ctx.globalAlpha = stamp[index] * dim;
          } else {
            ctx.fillStyle = `rgba(${rgb}, ${fillOpacity})`;
          }
          ctx.fillRect(x * PITCH, y * PITCH, CELL, CELL);
          if (colour) ctx.globalAlpha = 1;
        }
      }
    }
    if (fade > 0 && gridCanvas.width > 0) {
      ctx.globalAlpha = fade;
      ctx.drawImage(gridCanvas, 0, 0, width, height);
      ctx.globalAlpha = 1;
    }

    const pickup = arcade.logoPickup();
    const logo = pickup ? getLogo(pickup.harness) : null;
    if (pickup && logo?.complete && logo.naturalWidth) {
      const span = pickup.cells * PITCH - GAP;
      const dx = pickup.x * PITCH;
      const dy = pickup.y * PITCH;
      ctx.globalAlpha = pickup.alpha * LOGO_OPACITY * dim;
      if (MONOCHROME_HARNESSES.has(pickup.harness) && tintCtx) {
        const size = Math.max(1, Math.ceil(span));
        if (tintCanvas.width !== size || tintCanvas.height !== size) {
          tintCanvas.width = size;
          tintCanvas.height = size;
        } else {
          tintCtx.clearRect(0, 0, size, size);
        }
        tintCtx.globalCompositeOperation = "source-over";
        tintCtx.drawImage(logo, 0, 0, size, size);
        tintCtx.globalCompositeOperation = "source-in";
        tintCtx.fillStyle = `rgb(${rgb})`;
        tintCtx.fillRect(0, 0, size, size);
        ctx.drawImage(tintCanvas, dx, dy, span, span);
      } else {
        ctx.drawImage(logo, dx, dy, span, span);
      }
      ctx.globalAlpha = 1;
    }

    for (const sprite of arcade.sprites()) {
      const opacity =
        sprite.alpha *
        dim *
        (sprite.kind === "pacman" ? PAC_OPACITY : GHOST_OPACITY);
      if (opacity <= 0.02) continue;
      const fill = `rgba(${rgb}, ${opacity})`;
      if (sprite.kind === "pacman") drawPacman(ctx, sprite, fill);
      else drawGhost(ctx, sprite, fill);
    }

    const bubble = arcade.speechBubble();
    if (!bubble) {
      bubbleAt = null;
      return;
    }

    const target = { x: bubble.x * PITCH, y: bubble.y * PITCH };
    // Ease towards the speaker, but snap when they wrap through a tunnel
    // so the bubble doesn't sail across the whole canvas to catch up.
    const wrapped =
      bubbleAt && Math.abs(target.x - bubbleAt.x) > width / 3;
    bubbleAt =
      !bubbleAt || wrapped
        ? target
        : {
            x: bubbleAt.x + (target.x - bubbleAt.x) * BUBBLE_EASE,
            y: bubbleAt.y + (target.y - bubbleAt.y) * BUBBLE_EASE,
          };

    drawSpeechBubble(
      ctx,
      bubble.text,
      bubbleAt.x,
      bubbleAt.y,
      CELL,
      { width, height },
      bubble.alpha * BUBBLE_OPACITY * dim,
      { fg: `rgb(${rgb})`, bg: `rgb(${surfaceRgb})` },
    );
  };

  return { resize, updateTheme, paint };
}

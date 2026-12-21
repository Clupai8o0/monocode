import { hslToRgb, isHexColor, type Rgb } from "../../../shared/lib/colorUtils";

export const CRAYON_AREAS = [
  "rail",
  "sidebar",
  "bar",
  "pane",
  "composer",
  "footer",
  "accent",
] as const;
export type CrayonArea = (typeof CRAYON_AREAS)[number];
/** Lower-case #rrggbb for every area. */
export type CrayonPalette = Record<CrayonArea, string>;

export const CRAYON_AREA_LABELS: Record<CrayonArea, string> = {
  rail: "Project rail",
  sidebar: "Sidebar",
  bar: "Title bar",
  pane: "Chat",
  composer: "Composer",
  footer: "Footer",
  accent: "Accent",
};

export type CrayonPreset = {
  id: string;
  label: string;
  palette: CrayonPalette;
};

export const CRAYON_PRESETS: readonly CrayonPreset[] = [
  {
    id: "crayon-box",
    label: "Crayon box",
    palette: {
      rail: "#2f5bea",
      sidebar: "#ffcf33",
      bar: "#ff5a4f",
      pane: "#fff6dc",
      composer: "#9be564",
      footer: "#8e5bd9",
      accent: "#ff3d8b",
    },
  },
  {
    id: "arcade",
    label: "Arcade",
    palette: {
      rail: "#ff2e88",
      sidebar: "#3a1c9c",
      bar: "#00c2ff",
      pane: "#170b3b",
      composer: "#2b1670",
      footer: "#ffd400",
      accent: "#00f0a0",
    },
  },
  {
    id: "fruit-salad",
    label: "Fruit salad",
    palette: {
      rail: "#e63946",
      sidebar: "#ff9f1c",
      bar: "#8ac926",
      pane: "#fffbe6",
      composer: "#ffe14d",
      footer: "#6a4c93",
      accent: "#1982c4",
    },
  },
  {
    id: "deep-sea",
    label: "Deep sea",
    palette: {
      rail: "#003554",
      sidebar: "#006494",
      bar: "#00a6a6",
      pane: "#051923",
      composer: "#0b3a53",
      footer: "#f4a261",
      accent: "#ff6b6b",
    },
  },
  {
    id: "bubblegum",
    label: "Bubblegum",
    palette: {
      rail: "#ff5fa2",
      sidebar: "#ffc2e2",
      bar: "#9b7bff",
      pane: "#fff0f7",
      composer: "#b8f2e6",
      footer: "#5ec8ff",
      accent: "#ff2d7a",
    },
  },
  {
    id: "sunset",
    label: "Sunset",
    palette: {
      rail: "#5f0f40",
      sidebar: "#9a031e",
      bar: "#fb8b24",
      pane: "#26081c",
      composer: "#7a1f3d",
      footer: "#0f4c5c",
      accent: "#ffd166",
    },
  },
];

export const CRAYON_DEFAULT_PALETTE: CrayonPalette = CRAYON_PRESETS[0].palette;

function isColor(value: unknown): value is string {
  return typeof value === "string" && isHexColor(value);
}

export function isCrayonPalette(value: unknown): value is CrayonPalette {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === CRAYON_AREAS.length &&
    CRAYON_AREAS.every(
      (area) =>
        Object.prototype.hasOwnProperty.call(value, area) &&
        isColor((value as Partial<CrayonPalette>)[area]),
    )
  );
}

export function normalizeCrayonPalette(value: unknown): CrayonPalette {
  const palette = { ...CRAYON_DEFAULT_PALETTE };
  if (!value || typeof value !== "object" || Array.isArray(value))
    return palette;
  for (const area of CRAYON_AREAS) {
    const color = (value as Partial<CrayonPalette>)[area];
    if (isColor(color)) palette[area] = color.toLowerCase();
  }
  return palette;
}

export function parseCrayonPalette(raw: string | null): CrayonPalette {
  try {
    return normalizeCrayonPalette(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...CRAYON_DEFAULT_PALETTE };
  }
}

function samePalette(a: CrayonPalette, b: CrayonPalette): boolean {
  return CRAYON_AREAS.every((area) => a[area] === b[area]);
}

export function serializeCrayonPalette(palette: CrayonPalette): string | null {
  const normalized = normalizeCrayonPalette(palette);
  return samePalette(normalized, CRAYON_DEFAULT_PALETTE)
    ? null
    : JSON.stringify(normalized);
}

export function matchingCrayonPreset(palette: CrayonPalette): string | null {
  const normalized = normalizeCrayonPalette(palette);
  return (
    CRAYON_PRESETS.find((preset) => samePalette(preset.palette, normalized))
      ?.id ?? null
  );
}

function rgb(hex: string): Rgb {
  const value = Number.parseInt(hex.slice(1), 16);
  return { r: value >> 16, g: (value >> 8) & 255, b: value & 255 };
}

function toHex({ r, g, b }: Rgb): string {
  return "#" + [r, g, b].map((n) => n.toString(16).padStart(2, "0")).join("");
}

function mix(fill: string, toward: string, amount: number): string {
  const a = rgb(fill);
  const b = rgb(toward);
  const channel = (from: number, to: number) =>
    Math.round(from + (to - from) * amount);
  return toHex({
    r: channel(a.r, b.r),
    g: channel(a.g, b.g),
    b: channel(a.b, b.b),
  });
}

function luminance(hex: string): number {
  const { r, g, b } = rgb(hex);
  const linear = (byte: number) => {
    const c = byte / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * linear(r) + 0.7152 * linear(g) + 0.0722 * linear(b);
}

export function crayonContrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function crayonIsLight(fill: string): boolean {
  return crayonContrast(fill, "#000000") > crayonContrast(fill, "#ffffff");
}

export function crayonInk(fill: string): string {
  const light = mix(fill, "#ffffff", 0.92);
  const dark = mix(fill, "#000000", 0.88);
  const lightContrast = crayonContrast(fill, light);
  const darkContrast = crayonContrast(fill, dark);
  if (Math.max(lightContrast, darkContrast) < 4.5) {
    return crayonIsLight(fill) ? "#000000" : "#ffffff";
  }
  return darkContrast > lightContrast ? dark : light;
}

export function crayonScheme(palette: CrayonPalette): "dark" | "light" {
  return crayonIsLight(palette.pane) ? "light" : "dark";
}

export function crayonVariables(
  palette: CrayonPalette,
): Record<string, string> {
  const normalized = normalizeCrayonPalette(palette);
  const variables: Record<string, string> = {};
  for (const area of CRAYON_AREAS) {
    variables[`--crayon-${area}`] = normalized[area];
    variables[`--crayon-${area}-ink`] = crayonInk(normalized[area]);
  }
  // Menus sit a step off the chat colour and their content takes the chat's
  // ink (the fill is a layer beside it). On a mid-tone chat colour a step
  // towards the ink stops it reading, so the menu steps the other way.
  const ink = variables["--crayon-pane-ink"];
  let menu = mix(normalized.pane, ink, 0.08);
  if (crayonContrast(menu, ink) < 4.5) {
    const away = crayonIsLight(ink) ? "#000000" : "#ffffff";
    menu = mix(normalized.pane, away, 0.08);
  }
  variables["--crayon-menu"] = menu;
  variables["--crayon-menu-ink"] = ink;
  return variables;
}

export const CRAYON_VARIABLE_NAMES: readonly string[] = Object.keys(
  crayonVariables(CRAYON_DEFAULT_PALETTE),
);

export function shuffleCrayonPalette(
  random: () => number = Math.random,
): CrayonPalette {
  const between = (min: number, max: number) => min + random() * (max - min);
  const base = between(0, 360);
  const light = random() < 0.5;
  // Shuffle the golden-angle hues so neighbours vary without repeating a colour.
  const hues = CRAYON_AREAS.map((_, i) => base + i * 137.5);
  for (let i = hues.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [hues[i], hues[j]] = [hues[j], hues[i]];
  }

  const palette = {} as CrayonPalette;
  for (const [i, area] of CRAYON_AREAS.entries()) {
    const hue = hues[i];
    if (area === "pane") {
      palette.pane = toHex(
        light
          ? hslToRgb(hue, between(60, 90), between(90, 95))
          : hslToRgb(hue, between(45, 70), between(9, 15)),
      );
    } else if (area === "accent") {
      const saturation = between(85, 100);
      let lightness = between(50, 60);
      let accent = toHex(hslToRgb(hue, saturation, lightness));
      while (crayonContrast(accent, palette.pane) < 3) {
        lightness += light ? -1 : 1;
        accent = toHex(hslToRgb(hue, saturation, lightness));
      }
      palette.accent = accent;
    } else {
      palette[area] = toHex(hslToRgb(hue, between(70, 95), between(42, 66)));
    }
  }
  return palette;
}

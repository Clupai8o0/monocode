import { hslToRgb, isHexColor, type Rgb } from "../../../shared/lib/colorUtils";

export const SOLID_AREAS = [
  "rail",
  "sidebar",
  "bar",
  "pane",
  "composer",
  "footer",
  "accent",
] as const;
export type SolidArea = (typeof SOLID_AREAS)[number];
/** Lower-case #rrggbb for every area. */
export type SolidPalette = Record<SolidArea, string>;

export const SOLID_AREA_LABELS: Record<SolidArea, string> = {
  rail: "Project rail",
  sidebar: "Sidebar",
  bar: "Title bar",
  pane: "Chat",
  composer: "Composer",
  footer: "Footer",
  accent: "Accent",
};

export type SolidPreset = {
  id: string;
  label: string;
  palette: SolidPalette;
};

// The title bar and footer share the sidebar's shade: together they are the
// chrome the chat sits in, and the rail is one step darker again.
export const SOLID_PRESETS: readonly SolidPreset[] = [
  {
    id: "graphite",
    label: "Graphite",
    palette: {
      rail: "#090909",
      sidebar: "#121212",
      bar: "#121212",
      pane: "#1b1b1b",
      composer: "#252525",
      footer: "#121212",
      accent: "#459bf7",
    },
  },
  {
    id: "ink",
    label: "Ink",
    palette: {
      rail: "#080a0e",
      sidebar: "#0f1218",
      bar: "#0f1218",
      pane: "#171b23",
      composer: "#212631",
      footer: "#0f1218",
      accent: "#6ea8ff",
    },
  },
  {
    id: "moss",
    label: "Moss",
    palette: {
      rail: "#080b09",
      sidebar: "#101511",
      bar: "#101511",
      pane: "#181e1a",
      composer: "#222a24",
      footer: "#101511",
      accent: "#6fcf97",
    },
  },
  {
    id: "plum",
    label: "Plum",
    palette: {
      rail: "#0b090d",
      sidebar: "#141018",
      bar: "#141018",
      pane: "#1c1722",
      composer: "#272030",
      footer: "#141018",
      accent: "#b794f6",
    },
  },
  {
    id: "espresso",
    label: "Espresso",
    palette: {
      rail: "#0c0a08",
      sidebar: "#15110e",
      bar: "#15110e",
      pane: "#1f1a16",
      composer: "#2b241e",
      footer: "#15110e",
      accent: "#e8a468",
    },
  },
  {
    id: "paper",
    label: "Paper",
    palette: {
      rail: "#d9d6cf",
      sidebar: "#e6e4de",
      bar: "#e6e4de",
      pane: "#f7f6f2",
      composer: "#fdfdfb",
      footer: "#e6e4de",
      accent: "#2f6fde",
    },
  },
];

export const SOLID_DEFAULT_PALETTE: SolidPalette = SOLID_PRESETS[0].palette;

function isColor(value: unknown): value is string {
  return typeof value === "string" && isHexColor(value);
}

export function isSolidPalette(value: unknown): value is SolidPalette {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return (
    (prototype === Object.prototype || prototype === null) &&
    Reflect.ownKeys(value).length === SOLID_AREAS.length &&
    SOLID_AREAS.every(
      (area) =>
        Object.prototype.hasOwnProperty.call(value, area) &&
        isColor((value as Partial<SolidPalette>)[area]),
    )
  );
}

export function normalizeSolidPalette(value: unknown): SolidPalette {
  const palette = { ...SOLID_DEFAULT_PALETTE };
  if (!value || typeof value !== "object" || Array.isArray(value))
    return palette;
  for (const area of SOLID_AREAS) {
    const color = (value as Partial<SolidPalette>)[area];
    if (isColor(color)) palette[area] = color.toLowerCase();
  }
  return palette;
}

export function parseSolidPalette(raw: string | null): SolidPalette {
  try {
    return normalizeSolidPalette(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...SOLID_DEFAULT_PALETTE };
  }
}

function samePalette(a: SolidPalette, b: SolidPalette): boolean {
  return SOLID_AREAS.every((area) => a[area] === b[area]);
}

export function serializeSolidPalette(palette: SolidPalette): string | null {
  const normalized = normalizeSolidPalette(palette);
  return samePalette(normalized, SOLID_DEFAULT_PALETTE)
    ? null
    : JSON.stringify(normalized);
}

export function matchingSolidPreset(palette: SolidPalette): string | null {
  const normalized = normalizeSolidPalette(palette);
  return (
    SOLID_PRESETS.find((preset) => samePalette(preset.palette, normalized))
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

export function solidContrast(a: string, b: string): number {
  const x = luminance(a);
  const y = luminance(b);
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
}

export function solidIsLight(fill: string): boolean {
  return solidContrast(fill, "#000000") > solidContrast(fill, "#ffffff");
}

export function solidInk(fill: string): string {
  const light = mix(fill, "#ffffff", 0.92);
  const dark = mix(fill, "#000000", 0.88);
  const lightContrast = solidContrast(fill, light);
  const darkContrast = solidContrast(fill, dark);
  if (Math.max(lightContrast, darkContrast) < 4.5) {
    return solidIsLight(fill) ? "#000000" : "#ffffff";
  }
  return darkContrast > lightContrast ? dark : light;
}

export function solidScheme(palette: SolidPalette): "dark" | "light" {
  return solidIsLight(palette.pane) ? "light" : "dark";
}

export function solidVariables(palette: SolidPalette): Record<string, string> {
  const normalized = normalizeSolidPalette(palette);
  const variables: Record<string, string> = {};
  for (const area of SOLID_AREAS) {
    variables[`--solid-${area}`] = normalized[area];
    variables[`--solid-${area}-ink`] = solidInk(normalized[area]);
  }
  // Menus sit a step off the chat colour and their content takes the chat's
  // ink (the fill is a layer beside it). On a mid-tone chat colour a step
  // towards the ink stops it reading, so the menu steps the other way.
  const ink = variables["--solid-pane-ink"];
  let menu = mix(normalized.pane, ink, 0.08);
  if (solidContrast(menu, ink) < 4.5) {
    const away = solidIsLight(ink) ? "#000000" : "#ffffff";
    menu = mix(normalized.pane, away, 0.08);
  }
  variables["--solid-menu"] = menu;
  variables["--solid-menu-ink"] = ink;
  return variables;
}

export const SOLID_VARIABLE_NAMES: readonly string[] = Object.keys(
  solidVariables(SOLID_DEFAULT_PALETTE),
);

export function shuffleSolidPalette(
  random: () => number = Math.random,
): SolidPalette {
  const between = (min: number, max: number) => min + random() * (max - min);
  const hue = between(0, 360);
  const saturation = between(4, 24);
  const frame = between(4, 6);
  const sidebarLightness = frame + between(3, 4.5);
  const paneLightness = sidebarLightness + between(2.5, 4);
  const composerLightness = paneLightness + between(3.5, 5);
  const fill = (lightness: number) =>
    toHex(hslToRgb(hue, saturation, lightness));
  const pane = fill(paneLightness);

  const offset = [0, 30, -30, 180][Math.floor(random() * 4)] ?? 0;
  const accentHue = hue + offset;
  const accentSaturation = between(65, 90);
  let lightness = between(62, 70);
  let accent = toHex(hslToRgb(accentHue, accentSaturation, lightness));
  while (lightness < 95 && solidContrast(accent, pane) < 4.5) {
    lightness = Math.min(95, lightness + 1);
    accent = toHex(hslToRgb(accentHue, accentSaturation, lightness));
  }

  const sidebar = fill(sidebarLightness);
  return {
    rail: fill(frame),
    sidebar,
    bar: sidebar,
    pane,
    composer: fill(composerLightness),
    footer: sidebar,
    accent,
  };
}

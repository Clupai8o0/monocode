import { describe, expect, it } from "vitest";
import { hexToHsv } from "../../../shared/lib/colorUtils";
import {
  CRAYON_AREAS,
  CRAYON_AREA_LABELS,
  CRAYON_DEFAULT_PALETTE,
  CRAYON_PRESETS,
  CRAYON_VARIABLE_NAMES,
  crayonContrast,
  crayonInk,
  crayonIsLight,
  crayonScheme,
  crayonVariables,
  isCrayonPalette,
  matchingCrayonPreset,
  normalizeCrayonPalette,
  parseCrayonPalette,
  serializeCrayonPalette,
  shuffleCrayonPalette,
} from "./crayonTheme";

const defaults = CRAYON_DEFAULT_PALETTE;

describe("Crayon presets", () => {
  it("keeps the settings labels and preset colours in area order", () => {
    expect(
      CRAYON_AREAS.map((area) => [area, CRAYON_AREA_LABELS[area]]),
    ).toEqual([
      ["rail", "Project rail"],
      ["sidebar", "Sidebar"],
      ["bar", "Title bar"],
      ["pane", "Chat"],
      ["composer", "Composer"],
      ["footer", "Footer"],
      ["accent", "Accent"],
    ]);
    expect(defaults).toBe(CRAYON_PRESETS[0].palette);
    expect(
      CRAYON_PRESETS.map(({ id, label, palette }) => [
        id,
        label,
        CRAYON_AREAS.map((area) => palette[area]).join(" "),
      ]),
    ).toEqual([
      [
        "crayon-box",
        "Crayon box",
        "#2f5bea #ffcf33 #ff5a4f #fff6dc #9be564 #8e5bd9 #ff3d8b",
      ],
      [
        "arcade",
        "Arcade",
        "#ff2e88 #3a1c9c #00c2ff #170b3b #2b1670 #ffd400 #00f0a0",
      ],
      [
        "fruit-salad",
        "Fruit salad",
        "#e63946 #ff9f1c #8ac926 #fffbe6 #ffe14d #6a4c93 #1982c4",
      ],
      [
        "deep-sea",
        "Deep sea",
        "#003554 #006494 #00a6a6 #051923 #0b3a53 #f4a261 #ff6b6b",
      ],
      [
        "bubblegum",
        "Bubblegum",
        "#ff5fa2 #ffc2e2 #9b7bff #fff0f7 #b8f2e6 #5ec8ff #ff2d7a",
      ],
      [
        "sunset",
        "Sunset",
        "#5f0f40 #9a031e #fb8b24 #26081c #7a1f3d #0f4c5c #ffd166",
      ],
    ]);
  });

  it("has unique ids, complete palettes and distinct adjacent fills", () => {
    const ids = CRAYON_PRESETS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, palette } of CRAYON_PRESETS) {
      expect(isCrayonPalette(palette)).toBe(true);
      expect(
        matchingCrayonPreset({ ...palette, rail: palette.rail.toUpperCase() }),
      ).toBe(id);
      expect(palette.rail).not.toBe(palette.sidebar);
      for (const area of ["sidebar", "bar", "composer", "footer"] as const) {
        expect(palette[area]).not.toBe(palette.pane);
      }
    }
    expect(matchingCrayonPreset({ ...defaults, bar: "#123456" })).toBeNull();
  });
});

describe("Crayon palette settings", () => {
  it("requires plain objects with exactly seven hex strings for sync", () => {
    expect(isCrayonPalette({ ...defaults, pane: "#ABCDEF" })).toBe(true);
    const { rail, ...incomplete } = defaults;
    for (const value of [
      incomplete,
      { ...defaults, extra: rail },
      { ...incomplete, extra: rail },
      Object.assign(Object.create({ rail }), defaults),
      ...[null, 123456, [rail], "#fff", "#gggggg", "112233", "#12345678"].map(
        (pane) => ({ ...defaults, pane }),
      ),
    ]) {
      expect(isCrayonPalette(value)).toBe(false);
    }
  });

  it("repairs individual colours and discards unknown keys without mutating input", () => {
    const partial = {
      rail: "#AB12CD",
      sidebar: 12,
      pane: "#abc",
      extra: "#444444",
    };
    expect(normalizeCrayonPalette(partial)).toEqual({
      ...defaults,
      rail: "#ab12cd",
    });
    expect(partial.rail).toBe("#AB12CD");
    expect(normalizeCrayonPalette(defaults)).not.toBe(defaults);
    for (const value of [null, undefined, 1, "bad", [defaults]]) {
      expect(isCrayonPalette(value)).toBe(false);
      const result = normalizeCrayonPalette(value);
      expect(result).toEqual(defaults);
      expect(result).not.toBe(defaults);
    }
  });

  it("recovers missing, corrupted and partial settings", () => {
    for (const raw of [null, "", "{", "null", "[]", "123"]) {
      expect(parseCrayonPalette(raw)).toEqual(defaults);
    }
    expect(parseCrayonPalette('{"accent":"#FEED00","rail":false}')).toEqual({
      ...defaults,
      accent: "#feed00",
    });
  });

  it("round-trips in canonical order and omits the normalized default", () => {
    expect(serializeCrayonPalette(defaults)).toBeNull();
    expect(
      serializeCrayonPalette({ ...defaults, rail: "#2F5BEA", bar: "" }),
    ).toBeNull();
    const { accent, ...fills } = defaults;
    const raw = serializeCrayonPalette({ accent: "#AABBCC", ...fills });
    expect(Object.keys(JSON.parse(raw!))).toEqual(CRAYON_AREAS);
    expect(parseCrayonPalette(raw)).toEqual({ ...defaults, accent: "#aabbcc" });
    expect(serializeCrayonPalette(parseCrayonPalette(raw))).toBe(raw);
  });
});

describe("Crayon text and surfaces", () => {
  it("uses symmetric WCAG contrast in linear sRGB", () => {
    expect(crayonContrast("#000000", "#ffffff")).toBe(21);
    expect(crayonContrast("#ff0088", "#FF0088")).toBe(1);
    expect(crayonContrast("#777777", "#ffffff")).toBeCloseTo(4.478, 3);
    expect(crayonContrast("#ffffff", "#777777")).toBeCloseTo(4.478, 3);
  });

  it("tints ink towards the fill, falling back to pure ink around mid-grey", () => {
    for (const [fill, ink, light] of [
      ["#000000", "#ebebeb", false],
      ["#ffffff", "#1f1f1f", true],
      ["#777777", "#000000", true],
      ["#747474", "#ffffff", false],
      ["#ffff00", "#1f1f00", true],
      ["#0000ff", "#ebebff", false],
    ] as const) {
      expect(crayonInk(fill)).toBe(ink);
      expect(crayonIsLight(fill)).toBe(light);
      expect(crayonContrast(fill, ink)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every preset readable and takes the scheme from the pane", () => {
    for (const { palette } of CRAYON_PRESETS) {
      for (const fill of Object.values(palette)) {
        expect(crayonContrast(fill, crayonInk(fill))).toBeGreaterThanOrEqual(
          4.5,
        );
      }
    }
    expect(crayonScheme(defaults)).toBe("light");
    expect(crayonScheme(CRAYON_PRESETS[1].palette)).toBe("dark");
    expect(crayonScheme({ ...defaults, pane: "#000000" })).toBe("dark");
  });

  it("exports all 16 normalized variables and mixes menus towards pane ink", () => {
    const vars = crayonVariables({ ...defaults, rail: "#ABCDEF", pane: "bad" });
    expect(Object.keys(vars)).toEqual(CRAYON_VARIABLE_NAMES);
    expect(Object.keys(vars)).toHaveLength(16);
    for (const area of CRAYON_AREAS) {
      const fill = area === "rail" ? "#abcdef" : defaults[area];
      expect(vars[`--crayon-${area}`]).toBe(fill);
      expect(vars[`--crayon-${area}-ink`]).toBe(crayonInk(fill));
    }
    expect(vars["--crayon-menu"]).toBe("#ede5cc");
    expect(vars["--crayon-menu-ink"]).toBe(vars["--crayon-pane-ink"]);
  });

  it("keeps the chat's ink readable on menus over a mid-tone chat colour", () => {
    const vars = crayonVariables({ ...defaults, pane: "#777777" });
    expect(vars["--crayon-menu-ink"]).toBe(vars["--crayon-pane-ink"]);
    expect(
      crayonContrast(vars["--crayon-menu"], vars["--crayon-menu-ink"]),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

function expectRange(value: number, min: number, max: number) {
  expect(value).toBeGreaterThanOrEqual(min);
  expect(value).toBeLessThanOrEqual(max);
}

describe("Crayon shuffle", () => {
  it("produces distinct colours and a readable accent for 256 repeatable seeds", () => {
    const panes = new Set<string>();
    for (let seed = 0; seed < 256; seed++) {
      const palette = shuffleCrayonPalette(seededRandom(seed));
      expect(palette).toEqual(shuffleCrayonPalette(seededRandom(seed)));
      expect(isCrayonPalette(palette)).toBe(true);
      expect(new Set(Object.values(palette)).size).toBe(7);
      expect(
        crayonContrast(palette.accent, palette.pane),
      ).toBeGreaterThanOrEqual(3);
      panes.add(palette.pane);
    }
    expect(panes.size).toBeGreaterThan(200);
  });

  it("spreads hues by the golden angle and keeps fills in their HSL ranges", () => {
    const schemes = new Set<string>();
    for (const sample of [0, 0.25, 0.5, 0.75, 0.99999]) {
      const palette = shuffleCrayonPalette(() => sample);
      const scheme = crayonScheme(palette);
      schemes.add(scheme);
      const hues = CRAYON_AREAS.map((_, i) => (sample * 360 + i * 137.5) % 360);
      for (const area of CRAYON_AREAS) {
        const { h, s, v } = hexToHsv(palette[area]);
        const index = hues.findIndex(
          (hue) => Math.abs(((h - hue + 540) % 360) - 180) < 5,
        );
        expect(index).toBeGreaterThanOrEqual(0);
        hues.splice(index, 1);
        const lightness = v * (1 - s / 200);
        const saturation =
          (100 * (v - lightness)) / Math.min(lightness, 100 - lightness);
        // Quantising pale colours to bytes can move saturation by a few points.
        if (area === "pane") {
          const light = scheme === "light";
          expectRange(lightness, light ? 89.8 : 8.8, light ? 95.2 : 15.2);
          expectRange(saturation, light ? 56 : 41, light ? 94 : 74);
        } else if (area === "accent") {
          expectRange(saturation, 84, 100.01);
        } else {
          expectRange(lightness, 41.8, 66.2);
          expectRange(saturation, 69, 96);
        }
      }
    }
    expect(schemes.size).toBe(2);
  });
});

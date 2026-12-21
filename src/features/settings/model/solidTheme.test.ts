import { describe, expect, it } from "vitest";
import {
  SOLID_AREAS,
  SOLID_AREA_LABELS,
  SOLID_DEFAULT_PALETTE,
  SOLID_PRESETS,
  SOLID_VARIABLE_NAMES,
  solidContrast,
  solidInk,
  solidIsLight,
  solidScheme,
  solidVariables,
  isSolidPalette,
  matchingSolidPreset,
  normalizeSolidPalette,
  parseSolidPalette,
  serializeSolidPalette,
  shuffleSolidPalette,
} from "./solidTheme";

const defaults = SOLID_DEFAULT_PALETTE;

describe("Solid presets", () => {
  it("keeps the settings labels and preset colours in area order", () => {
    expect(SOLID_AREAS.map((area) => [area, SOLID_AREA_LABELS[area]])).toEqual([
      ["rail", "Project rail"],
      ["sidebar", "Sidebar"],
      ["bar", "Title bar"],
      ["pane", "Chat"],
      ["composer", "Composer"],
      ["footer", "Footer"],
      ["accent", "Accent"],
    ]);
    expect(defaults).toBe(SOLID_PRESETS[0].palette);
    expect(
      SOLID_PRESETS.map(({ id, label, palette }) => [
        id,
        label,
        SOLID_AREAS.map((area) => palette[area]).join(" "),
      ]),
    ).toEqual([
      [
        "graphite",
        "Graphite",
        "#090909 #121212 #121212 #1b1b1b #252525 #121212 #459bf7",
      ],
      ["ink", "Ink", "#080a0e #0f1218 #0f1218 #171b23 #212631 #0f1218 #6ea8ff"],
      [
        "moss",
        "Moss",
        "#080b09 #101511 #101511 #181e1a #222a24 #101511 #6fcf97",
      ],
      [
        "plum",
        "Plum",
        "#0b090d #141018 #141018 #1c1722 #272030 #141018 #b794f6",
      ],
      [
        "espresso",
        "Espresso",
        "#0c0a08 #15110e #15110e #1f1a16 #2b241e #15110e #e8a468",
      ],
      [
        "paper",
        "Paper",
        "#d9d6cf #e6e4de #e6e4de #f7f6f2 #fdfdfb #e6e4de #2f6fde",
      ],
    ]);
  });

  it("has unique ids, complete palettes and a shared chrome colour", () => {
    const ids = SOLID_PRESETS.map(({ id }) => id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const { id, palette } of SOLID_PRESETS) {
      expect(isSolidPalette(palette)).toBe(true);
      expect(
        matchingSolidPreset({ ...palette, rail: palette.rail.toUpperCase() }),
      ).toBe(id);
      expect(palette.bar).toBe(palette.sidebar);
      expect(palette.footer).toBe(palette.sidebar);
      expect(palette.rail).not.toBe(palette.sidebar);
      for (const area of ["rail", "sidebar", "composer"] as const) {
        expect(palette[area]).not.toBe(palette.pane);
      }
    }
    expect(matchingSolidPreset({ ...defaults, bar: "#123456" })).toBeNull();
  });
});

describe("Solid palette settings", () => {
  it("requires plain objects with exactly seven hex strings for sync", () => {
    expect(isSolidPalette({ ...defaults, pane: "#ABCDEF" })).toBe(true);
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
      expect(isSolidPalette(value)).toBe(false);
    }
  });

  it("repairs individual colours and discards unknown keys without mutating input", () => {
    const partial = {
      rail: "#AB12CD",
      sidebar: 12,
      pane: "#abc",
      extra: "#444444",
    };
    expect(normalizeSolidPalette(partial)).toEqual({
      ...defaults,
      rail: "#ab12cd",
    });
    expect(partial.rail).toBe("#AB12CD");
    expect(normalizeSolidPalette(defaults)).not.toBe(defaults);
    for (const value of [null, undefined, 1, "bad", [defaults]]) {
      expect(isSolidPalette(value)).toBe(false);
      const result = normalizeSolidPalette(value);
      expect(result).toEqual(defaults);
      expect(result).not.toBe(defaults);
    }
  });

  it("recovers missing, corrupted and partial settings", () => {
    for (const raw of [null, "", "{", "null", "[]", "123"]) {
      expect(parseSolidPalette(raw)).toEqual(defaults);
    }
    expect(parseSolidPalette('{"accent":"#FEED00","rail":false}')).toEqual({
      ...defaults,
      accent: "#feed00",
    });
  });

  it("round-trips in canonical order and omits the normalized default", () => {
    expect(serializeSolidPalette(defaults)).toBeNull();
    expect(
      serializeSolidPalette({ ...defaults, rail: "#090909", bar: "" }),
    ).toBeNull();
    const { accent, ...fills } = defaults;
    const raw = serializeSolidPalette({ accent: "#AABBCC", ...fills });
    expect(Object.keys(JSON.parse(raw!))).toEqual(SOLID_AREAS);
    expect(parseSolidPalette(raw)).toEqual({ ...defaults, accent: "#aabbcc" });
    expect(serializeSolidPalette(parseSolidPalette(raw))).toBe(raw);
  });
});

describe("Solid text and surfaces", () => {
  it("uses symmetric WCAG contrast in linear sRGB", () => {
    expect(solidContrast("#000000", "#ffffff")).toBe(21);
    expect(solidContrast("#ff0088", "#FF0088")).toBe(1);
    expect(solidContrast("#777777", "#ffffff")).toBeCloseTo(4.478, 3);
    expect(solidContrast("#ffffff", "#777777")).toBeCloseTo(4.478, 3);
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
      expect(solidInk(fill)).toBe(ink);
      expect(solidIsLight(fill)).toBe(light);
      expect(solidContrast(fill, ink)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every preset readable and takes the scheme from the pane", () => {
    for (const { id, palette } of SOLID_PRESETS) {
      expect(solidScheme(palette)).toBe(id === "paper" ? "light" : "dark");
      expect(
        solidContrast(palette.accent, palette.pane),
      ).toBeGreaterThanOrEqual(3);
      for (const fill of Object.values(palette)) {
        expect(solidContrast(fill, solidInk(fill))).toBeGreaterThanOrEqual(4.5);
      }
    }
    expect(solidScheme({ ...defaults, pane: "#ffffff" })).toBe("light");
  });

  it("exports all 16 normalized variables and mixes menus towards pane ink", () => {
    const vars = solidVariables({ ...defaults, rail: "#ABCDEF", pane: "bad" });
    expect(Object.keys(vars)).toEqual(SOLID_VARIABLE_NAMES);
    expect(Object.keys(vars)).toHaveLength(16);
    for (const area of SOLID_AREAS) {
      const fill = area === "rail" ? "#abcdef" : defaults[area];
      expect(vars[`--solid-${area}`]).toBe(fill);
      expect(vars[`--solid-${area}-ink`]).toBe(solidInk(fill));
    }
    expect(vars["--solid-menu"]).toBe("#2c2c2c");
    expect(vars["--solid-menu-ink"]).toBe(vars["--solid-pane-ink"]);
  });

  it("keeps the chat's ink readable on menus over a mid-tone chat colour", () => {
    const vars = solidVariables({ ...defaults, pane: "#777777" });
    expect(vars["--solid-menu-ink"]).toBe(vars["--solid-pane-ink"]);
    expect(
      solidContrast(vars["--solid-menu"], vars["--solid-menu-ink"]),
    ).toBeGreaterThanOrEqual(4.5);
  });
});

function seededRandom(seed: number) {
  return () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 2 ** 32;
  };
}

describe("Solid shuffle", () => {
  it("steps up from a dark frame to the composer across 200 seeded shuffles", () => {
    const random = seededRandom(42);
    const replay = seededRandom(42);
    // Contrast against black increases strictly with relative luminance.
    const againstBlack = (fill: string) => solidContrast(fill, "#000000");
    const panes = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const palette = shuffleSolidPalette(random);
      expect(palette).toEqual(shuffleSolidPalette(replay));
      expect(isSolidPalette(palette)).toBe(true);
      expect(solidScheme(palette)).toBe("dark");
      const { rail, sidebar, bar, pane, composer, footer, accent } = palette;
      expect(new Set(Object.values(palette)).size).toBe(5);
      expect(bar).toBe(sidebar);
      expect(footer).toBe(sidebar);
      expect(againstBlack(rail)).toBeLessThan(againstBlack(sidebar));
      expect(againstBlack(sidebar)).toBeLessThan(againstBlack(pane));
      expect(againstBlack(pane)).toBeLessThan(againstBlack(composer));
      expect(solidContrast(accent, pane)).toBeGreaterThanOrEqual(4.5);
      panes.add(pane);
    }
    expect(panes.size).toBeGreaterThan(150);
  });

  it.each([
    [0, "#0b0a0a", "#131111", "#191717", "#222020", "#dd5f5f"],
    [0.25, "#0b0d0a", "#141612", "#1b1e19", "#252922", "#62e562"],
    [0.5, "#0b0f0f", "#131919", "#1a2323", "#242f2f", "#65eba8"],
    [0.75, "#0e0b11", "#19141d", "#221b28", "#2e2536", "#adf269"],
    [0.99999, "#130c0c", "#211414", "#2e1c1c", "#3e2626", "#6ef7f7"],
  ] as const)(
    "uses tonal fills and the corresponding accent offset for a draw of %s",
    (sample, rail, sidebar, pane, composer, accent) => {
      expect(shuffleSolidPalette(() => sample)).toEqual({
        rail,
        sidebar,
        bar: sidebar,
        pane,
        composer,
        footer: sidebar,
        accent,
      });
    },
  );

  it("lightens a blue accent only until it clears the contrast threshold", () => {
    let draws = 0;
    const { accent, pane } = shuffleSolidPalette(() =>
      draws++ === 0 ? 2 / 3 : 0,
    );
    expect(draws).toBe(9);
    // At 240° and 65% saturation, 66% lightness falls short and 67% passes.
    expect(solidContrast("#7070e1", pane)).toBeLessThan(4.5);
    expect(accent).toBe("#7474e2");
    expect(solidContrast(accent, pane)).toBeGreaterThanOrEqual(4.5);
  });
});

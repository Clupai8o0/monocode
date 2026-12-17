import type { Hat, Hemisphere } from "../../model/types";

const southernZones = new Set([
  "Pacific/Auckland", "Pacific/Fiji",
  "America/Sao_Paulo", "America/Santiago", "America/Montevideo",
  "Africa/Johannesburg", "Africa/Maputo", "Africa/Windhoek",
]);

/**
 * "auto" -> "south" when the time zone starts with Australia/, Antarctica/,
 * or is one of Pacific/Auckland, Pacific/Fiji, America/Argentina/*,
 * America/Sao_Paulo, America/Santiago, America/Montevideo, Africa/Johannesburg,
 * Africa/Maputo, Africa/Windhoek; else "north".
 */
export function resolveHemisphere(
  setting: Hemisphere,
  timeZone?: string,
): "south" | "north" {
  if (setting !== "auto") {
    return setting;
  }
  const zone = timeZone ?? Intl.DateTimeFormat().resolvedOptions().timeZone;
  return zone.startsWith("Australia/") || zone.startsWith("Antarctica/") ||
    zone.startsWith("America/Argentina/") || southernZones.has(zone)
    ? "south" : "north";
}

const northernSeasons: Hat[] = ["beanie", "flower", "shades", "leaf"];

/**
 * Local date rules, first match wins:
 * 31 Oct -> pumpkin; 1 Dec to 1 Jan -> santa;
 * south: Dec-Feb shades, Mar-May leaf, Jun-Aug beanie, Sep-Nov flower;
 * north: Jun-Aug shades, Sep-Nov leaf, Dec-Feb beanie, Mar-May flower.
 */
export function seasonalHat(date: Date, hemisphere: "south" | "north"): Hat {
  const month = date.getMonth();
  const day = date.getDate();
  if (month === 9 && day === 31) {
    return "pumpkin";
  }
  if (month === 11 || (month === 0 && day === 1)) {
    return "santa";
  }
  // Shift December to the start of winter and reverse seasons in the south.
  const offset = hemisphere === "south" ? 7 : 1;
  return northernSeasons[Math.floor(((month + offset) % 12) / 3)];
}

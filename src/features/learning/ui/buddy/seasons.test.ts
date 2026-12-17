import { describe, expect, it, vi } from "vitest";
import { resolveHemisphere, seasonalHat } from "./seasons";

describe("resolveHemisphere", () => {
  it.each([
    "Australia/Melbourne", "Australia/Perth", "Antarctica/McMurdo",
    "Pacific/Auckland", "Pacific/Fiji", "America/Argentina/Buenos_Aires",
    "America/Sao_Paulo", "America/Santiago", "America/Montevideo",
    "Africa/Johannesburg", "Africa/Maputo", "Africa/Windhoek",
  ])("recognizes %s", (zone) => {
    expect(resolveHemisphere("auto", zone)).toBe("south");
  });

  it.each(["Europe/London", "Pacific/Honolulu", "Africa/Cairo", "Australia", "UTC"])(
    "defaults to north for %s", (zone) => {
      expect(resolveHemisphere("auto", zone)).toBe("north");
    },
  );

  it("uses the system time zone unless explicitly overridden", () => {
    const options = Intl.DateTimeFormat().resolvedOptions();
    const spy = vi.spyOn(Intl.DateTimeFormat.prototype, "resolvedOptions")
      .mockReturnValue({ ...options, timeZone: "Australia/Sydney" });
    try {
      expect(resolveHemisphere("auto")).toBe("south");
      expect(resolveHemisphere("north")).toBe("north");
      expect(resolveHemisphere("south", "Europe/London")).toBe("south");
    } finally {
      spy.mockRestore();
    }
  });
});

describe("seasonalHat", () => {
  it.each([
    [1, 1, "santa", "santa"],
    [1, 2, "beanie", "shades"],
    [2, 29, "beanie", "shades"],
    [3, 1, "flower", "leaf"],
    [4, 15, "flower", "leaf"],
    [5, 31, "flower", "leaf"],
    [6, 1, "shades", "beanie"],
    [7, 15, "shades", "beanie"],
    [8, 31, "shades", "beanie"],
    [9, 1, "leaf", "flower"],
    [10, 30, "leaf", "flower"],
    [10, 31, "pumpkin", "pumpkin"],
    [11, 1, "leaf", "flower"],
    [11, 30, "leaf", "flower"],
    [12, 1, "santa", "santa"],
    [12, 31, "santa", "santa"],
  ] as const)("uses local date %i/%i in both hemispheres", (month, day, north, south) => {
    const date = new Date(2028, month - 1, day);
    expect(seasonalHat(date, "north")).toBe(north);
    expect(seasonalHat(date, "south")).toBe(south);
  });
});

// CONTRACT STUB, piece B fills the bodies. Keep every export and signature.
import type { Hat, Hemisphere } from "../../model/types";

/**
 * "auto" -> "south" when the time zone starts with Australia/, Antarctica/,
 * or is one of Pacific/Auckland, Pacific/Fiji, America/Argentina/*,
 * America/Sao_Paulo, America/Santiago, America/Montevideo, Africa/Johannesburg,
 * Africa/Maputo, Africa/Windhoek; else "north".
 */
export function resolveHemisphere(
  _setting: Hemisphere,
  _timeZone?: string,
): "south" | "north" {
  return "south";
}

/**
 * Local date rules, first match wins:
 * 31 Oct -> pumpkin; 1 Dec to 1 Jan -> santa;
 * south: Dec-Feb shades, Mar-May leaf, Jun-Aug beanie, Sep-Nov flower;
 * north: Jun-Aug shades, Sep-Nov leaf, Dec-Feb beanie, Mar-May flower.
 */
export function seasonalHat(_date: Date, _hemisphere: "south" | "north"): Hat {
  return "santa";
}

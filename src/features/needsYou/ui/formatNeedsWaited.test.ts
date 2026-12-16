import { describe, expect, it } from "vitest";
import { formatNeedsWaited } from "./formatNeedsWaited";

describe("formatNeedsWaited", () => {
  const now = 1_000_000_000_000;

  it("formats short waits", () => {
    expect(formatNeedsWaited(now, now)).toBe("now");
    expect(formatNeedsWaited(now, now - 4 * 60_000)).toBe("4m");
    expect(formatNeedsWaited(now, now - 2 * 3_600_000)).toBe("2h");
    expect(formatNeedsWaited(now, now - 3 * 86_400_000)).toBe("3d");
  });
});
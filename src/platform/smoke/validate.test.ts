import { describe, expect, it } from "vitest";
import { parseSmokeScript } from "./validate";

describe("parseSmokeScript", () => {
  it("rejects an unknown step kind with a clear error", () => {
    expect(() =>
      parseSmokeScript({
        name: "bad",
        steps: [{ do: "dance", text: "x" }],
      }),
    ).toThrow(/step 0: unknown or missing do/);
  });

  it("rejects click without text or selector", () => {
    expect(() =>
      parseSmokeScript({
        name: "bad",
        steps: [{ do: "click" }],
      }),
    ).toThrow(/click needs text or selector/);
  });
});

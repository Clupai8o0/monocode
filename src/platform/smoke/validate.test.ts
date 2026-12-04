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

  it("rejects a nested measure inside measure", () => {
    expect(() =>
      parseSmokeScript({
        name: "bad",
        steps: [
          {
            do: "measure",
            name: "x",
            text: "hello",
            action: {
              do: "measure",
              name: "y",
              text: "hello",
              action: { do: "click", text: "Go" },
            },
          },
        ],
      }),
    ).toThrow(/measure action cannot be measure/);
  });
});

it("accepts quit with save and rejects a non-boolean save", () => {
  const base = { name: "q", timeoutMs: 1000 };
  expect(
    parseSmokeScript({ ...base, steps: [{ do: "quit", save: true }] }).steps[0],
  ).toEqual({ do: "quit", save: true });
  expect(() =>
    parseSmokeScript({ ...base, steps: [{ do: "quit", save: "yes" }] }),
  ).toThrow(/save must be a boolean/);
});

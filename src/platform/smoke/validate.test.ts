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

it("reads text, in, selector and gone targets", () => {
  const base = { name: "t", timeoutMs: 1000 };
  const steps = parseSmokeScript({
    ...base,
    steps: [
      { do: "waitFor", text: "hi", in: "[data-x]" },
      { do: "expectNot", selector: "button" },
      {
        do: "measure",
        name: "m",
        selector: "button",
        gone: true,
        action: { do: "click", selector: "button" },
      },
    ],
  }).steps;
  expect(steps[0]).toMatchObject({ text: "hi", in: "[data-x]" });
  expect(steps[1]).toMatchObject({ selector: "button" });
  expect(steps[2]).toMatchObject({ selector: "button", gone: true });
  expect(() =>
    parseSmokeScript({
      ...base,
      steps: [{ do: "expect", text: "a", selector: "b" }],
    }),
  ).toThrow(/text \(with optional in\) or selector/);
  expect(() =>
    parseSmokeScript({
      ...base,
      steps: [
        {
          do: "measure",
          name: "m",
          text: "a",
          gone: "yes",
          action: { do: "click", text: "a" },
        },
      ],
    }),
  ).toThrow(/gone must be a boolean/);
});

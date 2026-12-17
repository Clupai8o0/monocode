import { describe, expect, it } from "vitest";
import { parseSmokeScript } from "./validate";

describe("parseSmokeScript", () => {
  it("accepts paste as a step and a measure action", () => {
    const paste = { do: "paste", text: "line\n", repeat: 3, selector: "#prompt" };
    const script = parseSmokeScript({
      name: "paste",
      steps: [paste, { do: "measure", name: "pasted", text: "ready", action: paste }],
    });
    expect(script.steps[0]).toEqual(paste);
    expect(script.steps[1]).toMatchObject({ action: paste });
    expect(parseSmokeScript({ name: "empty", steps: [{ do: "paste", text: "" }] }).steps[0])
      .toMatchObject({ do: "paste", text: "" });
    expect(parseSmokeScript({ name: "zero", steps: [{ do: "paste", text: "x", repeat: 0 }] }).steps[0])
      .toMatchObject({ do: "paste", repeat: 0 });
  });

  it.each([-1, 1.5, "2", Infinity])("rejects invalid paste repeat %s", (repeat) => {
    for (const step of [
      { do: "paste", text: "x", repeat },
      { do: "measure", name: "pasted", text: "ready", action: { do: "paste", text: "x", repeat } },
    ]) {
      expect(() => parseSmokeScript({ name: "bad", steps: [step] })).toThrow(/repeat must be a non-negative whole number/);
    }
  });

  it.each([undefined, 3])("rejects paste with non-string text %s", (text) => {
    expect(() => parseSmokeScript({ name: "bad", steps: [{ do: "paste", text }] })).toThrow(/text must be a string/);
  });

  it("accepts scroll to top or bottom and rejects other targets", () => {
    const script = parseSmokeScript({
      name: "scroll",
      steps: [{ do: "scroll", selector: "[data-x]", to: "top" }],
    });
    expect(script.steps[0]).toEqual({ do: "scroll", selector: "[data-x]", to: "top" });
    expect(() =>
      parseSmokeScript({
        name: "bad",
        steps: [{ do: "scroll", selector: "[data-x]", to: "middle" }],
      }),
    ).toThrow(/to must be top or bottom/);
  });

  it.each(["windowHide", "windowShow"])("accepts %s alone and inside measure", (kind) => {
    const steps = [
      { do: kind },
      { do: "measure", name: "visibility", message: "changed", action: { do: kind } },
    ];
    expect(parseSmokeScript({ name: "window", steps }).steps).toEqual(steps);
  });

  it("accepts lowPower as a step and as a measure action", () => {
    const script = parseSmokeScript({
      name: "power",
      steps: [
        { do: "lowPower", on: true },
        {
          do: "measure",
          name: "switch",
          selector: "html[data-power=saving] body",
          action: { do: "lowPower", on: false },
        },
      ],
    });
    expect(script.steps[0]).toEqual({ do: "lowPower", on: true });
    expect(script.steps[1]).toMatchObject({
      action: { do: "lowPower", on: false },
    });
  });

  it("rejects lowPower without a boolean on", () => {
    expect(() =>
      parseSmokeScript({ name: "bad", steps: [{ do: "lowPower", on: "yes" }] }),
    ).toThrow(/lowPower needs on: true or false/);
  });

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

it("accepts message targets and rejects invalid or combined forms", () => {
  const base = { name: "msg", timeoutMs: 1000 };
  const steps = parseSmokeScript({
    ...base,
    steps: [
      { do: "waitFor", message: "smoke:ok" },
      { do: "expect", message: "smoke:ready" },
      { do: "expectNot", message: "smoke:error" },
      {
        do: "measure",
        name: "preview",
        message: "smoke:painted",
        action: { do: "click", text: "Open" },
      },
    ],
  }).steps;
  expect(steps[0]).toMatchObject({ do: "waitFor", message: "smoke:ok" });
  expect(steps[1]).toMatchObject({ do: "expect", message: "smoke:ready" });
  expect(steps[2]).toMatchObject({ do: "expectNot", message: "smoke:error" });
  expect(steps[3]).toMatchObject({ do: "measure", message: "smoke:painted" });

  expect(() =>
    parseSmokeScript({ ...base, steps: [{ do: "waitFor", message: "" }] }),
  ).toThrow(/step 0: message must be a non-empty string/);
  expect(() =>
    parseSmokeScript({ ...base, steps: [{ do: "waitFor", message: 123 }] }),
  ).toThrow(/step 0: message must be a non-empty string/);
  expect(() =>
    parseSmokeScript({
      ...base,
      steps: [{ do: "waitFor", message: "smoke:ok", text: "hi" }],
    }),
  ).toThrow(/message cannot be combined with text, selector, or in/);
  expect(() =>
    parseSmokeScript({
      ...base,
      steps: [{ do: "expect", message: "smoke:ok", selector: ".box" }],
    }),
  ).toThrow(/message cannot be combined with text, selector, or in/);
  expect(() =>
    parseSmokeScript({
      ...base,
      steps: [{ do: "expectNot", message: "smoke:ok", in: ".box" }],
    }),
  ).toThrow(/message cannot be combined with text, selector, or in/);
});

describe("activity step", () => {
  it("parses name and a positive window", () => {
    const script = parseSmokeScript({
      name: "idle",
      steps: [{ do: "activity", name: "idle", ms: 1000 }],
    });
    expect(script.steps[0]).toEqual({ do: "activity", name: "idle", ms: 1000 });
  });

  it("rejects a zero window and use as a measure action", () => {
    expect(() =>
      parseSmokeScript({
        name: "x",
        steps: [{ do: "activity", name: "i", ms: 0 }],
      }),
    ).toThrow(/ms must be a positive number/);
    expect(() =>
      parseSmokeScript({
        name: "x",
        steps: [
          {
            do: "measure",
            name: "m",
            text: "a",
            action: { do: "activity", name: "i", ms: 10 },
          },
        ],
      }),
    ).toThrow();
  });

  it("accepts nth on a selector click and rejects it otherwise", () => {
    const script = parseSmokeScript({
      name: "nth",
      steps: [{ do: "click", selector: "button[data-rewind-code]", nth: 1 }],
    });
    expect(script.steps[0]).toEqual({
      do: "click",
      selector: "button[data-rewind-code]",
      nth: 1,
    });
    expect(() =>
      parseSmokeScript({ name: "bad", steps: [{ do: "click", text: "Rewind", nth: 1 }] }),
    ).toThrow();
    expect(() =>
      parseSmokeScript({ name: "bad", steps: [{ do: "click", selector: "b", nth: -1 }] }),
    ).toThrow();
    expect(() =>
      parseSmokeScript({ name: "bad", steps: [{ do: "click", selector: "b", nth: 1.5 }] }),
    ).toThrow();
  });
});

describe("selector value targets", () => {
  it("keeps value on a selector target and rejects it without one", () => {
    const script = parseSmokeScript({
      name: "value",
      steps: [{ do: "waitFor", selector: "textarea", value: "Alpha" }],
    });
    expect(script.steps[0]).toEqual({
      do: "waitFor",
      selector: "textarea",
      value: "Alpha",
    });
    expect(() =>
      parseSmokeScript({
        name: "bad",
        steps: [{ do: "waitFor", text: "x", value: "Alpha" }],
      }),
    ).toThrow(/value needs a selector/);
  });
});

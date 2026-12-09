// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savePowerMode } from "../../power/model/powerMode";
import { emitEffortChange } from "../model/effortAsk";
import { resetHarnessModelOverlays, setHarnessModels } from "../model/models";
import {
  EffortMeter,
  effortMeterLevel,
  effortStepDelays,
} from "./EffortMeter";

describe("effortMeterLevel", () => {
  it("fills one bar per step from low to max", () => {
    expect(
      ["low", "medium", "high", "xhigh", "max"].map(effortMeterLevel),
    ).toEqual([1, 2, 3, 4, 5]);
  });

  it("cannot show a level outside the five", () => {
    expect(effortMeterLevel("ultracode")).toBeNull();
    expect(effortMeterLevel("off")).toBeNull();
    expect(effortMeterLevel(undefined)).toBeNull();
  });
});

describe("effortStepDelays", () => {
  it("fills upward, lowest changed bar first", () => {
    expect(effortStepDelays(1, 4)).toEqual([0, 0, 70, 140, 0]);
  });

  it("drains downward, highest changed bar first", () => {
    expect(effortStepDelays(4, 1)).toEqual([0, 140, 70, 0, 0]);
  });

  it("does not wait when nothing changes", () => {
    expect(effortStepDelays(3, 3)).toEqual([0, 0, 0, 0, 0]);
  });

  it("finishes the longest walk inside the 450 ms budget", () => {
    expect(Math.max(...effortStepDelays(1, 5)) + 150).toBeLessThanOrEqual(450);
  });
});

describe("EffortMeter component", () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    savePowerMode("never");
    setHarnessModels("claude", [
      {
        id: "claude:opus-5-5",
        harness: "claude",
        name: "Claude Opus 5.5",
        nativeId: "claude-opus-5-5",
        settings: [
          {
            id: "effort",
            label: "Reasoning",
            kind: "select",
            value: "high",
            options: [
              { value: "max", label: "Max" },
              { value: "xhigh", label: "Extra High" },
              { value: "high", label: "High" },
              { value: "medium", label: "Medium" },
              { value: "low", label: "Low" },
            ],
          },
        ],
      },
    ]);
    container = document.createElement("div");
    document.body.append(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => root.unmount());
    container.remove();
    resetHarnessModelOverlays();
    savePowerMode("follow");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("renders data-effort-meter and data-level for a Claude session with effort", () => {
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:opus-5-5",
          values: { effort: "high" },
        }),
      ),
    );
    const button = container.querySelector<HTMLButtonElement>(
      "[data-effort-meter]",
    );
    expect(button).not.toBeNull();
    expect(button?.getAttribute("data-level")).toBe("high");
    expect(button?.querySelectorAll(".effort-meter-step")).toHaveLength(5);
    expect(button?.querySelectorAll(".effort-meter-fill[data-on]")).toHaveLength(
      3,
    );
  });

  it("renders nothing for non-Claude sessions or models without an effort setting", () => {
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "grok",
          model: "grok:grok-4.6",
          values: { effort: "high" },
        }),
      ),
    );
    expect(container.querySelector("[data-effort-meter]")).toBeNull();

    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:unknown",
          values: { effort: "high" },
        }),
      ),
    );
    expect(container.querySelector("[data-effort-meter]")).toBeNull();
  });

  it("shows a chip on an emitted change for its session only and clears it after 1.8 s", () => {
    vi.useFakeTimers();
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:opus-5-5",
          values: { effort: "high" },
        }),
      ),
    );

    act(() => {
      emitEffortChange("s2", {
        settingId: "effort",
        value: "xhigh",
        direction: "raised",
      });
    });
    expect(container.querySelector(".effort-meter-chip")).toBeNull();

    act(() => {
      emitEffortChange("s1", {
        settingId: "effort",
        value: "xhigh",
        direction: "raised",
      });
    });
    expect(container.querySelector(".effort-meter-chip")?.textContent).toBe(
      "↑ xhigh",
    );

    act(() => {
      vi.advanceTimersByTime(1800);
    });
    expect(container.querySelector(".effort-meter-chip")).toBeNull();

    act(() => {
      emitEffortChange("s1", {
        settingId: "effort",
        value: "low",
        direction: "lowered",
      });
    });
    expect(container.querySelector(".effort-meter-chip")?.textContent).toBe(
      "↓ low",
    );
  });

  it("removes step delays and marks power saving when power saving is on", () => {
    savePowerMode("always");
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:opus-5-5",
          values: { effort: "low" },
        }),
      ),
    );
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:opus-5-5",
          values: { effort: "xhigh" },
        }),
      ),
    );
    const button = container.querySelector<HTMLButtonElement>(
      "[data-effort-meter]",
    )!;
    expect(button.hasAttribute("data-power-saving")).toBe(true);
    const fills = [...button.querySelectorAll<HTMLElement>(".effort-meter-fill")];
    expect(fills.map((el) => el.style.transitionDelay)).toEqual([
      "0ms",
      "0ms",
      "0ms",
      "0ms",
      "0ms",
    ]);
  });

  it("calls onClick when clicked", () => {
    const onClick = vi.fn();
    act(() =>
      root.render(
        createElement(EffortMeter, {
          sessionId: "s1",
          harness: "claude",
          model: "claude:opus-5-5",
          values: { effort: "high" },
          onClick,
        }),
      ),
    );
    act(() => {
      container.querySelector<HTMLButtonElement>("[data-effort-meter]")!.click();
    });
    expect(onClick).toHaveBeenCalledTimes(1);
  });
});

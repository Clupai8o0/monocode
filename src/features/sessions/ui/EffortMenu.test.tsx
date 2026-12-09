// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../../integrations/harness/core/availability", () => ({
  getHarnessAvailabilitySnapshot: () => 0,
  harnessUnavailableHint: () => "Unavailable",
  hasProbedHarnessAvailability: () => true,
  isHarnessAvailable: () => true,
  probeHarnessAvailability: () => Promise.resolve(),
  subscribeHarnessAvailability: () => () => undefined,
}));

vi.mock("../../../integrations/harness/core/registry", () => ({
  refreshHarnessCatalogs: () => Promise.resolve(),
}));

import { EffortMenu } from "./EffortMenu";
import { ModelPicker } from "./ModelPicker";
import {
  resetHarnessModelOverlays,
  type ModelSetting,
} from "../model/models";

const EFFORT_SETTING: ModelSetting = {
  id: "effort",
  label: "Reasoning",
  kind: "select",
  value: "medium",
  options: [
    { value: "low", label: "Low" },
    { value: "medium", label: "Medium" },
    { value: "high", label: "High" },
    { value: "max", label: "Max" },
  ],
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  localStorage.clear();
  resetHarnessModelOverlays();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  resetHarnessModelOverlays();
  container.remove();
  vi.unstubAllGlobals();
});

function keyDown(target: EventTarget, key: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

describe("EffortMenu", () => {
  it("renders one radio per option with the current one checked", () => {
    const anchor = document.createElement("button");
    container.append(anchor);

    act(() => {
      root.render(
        <EffortMenu
          anchor={anchor}
          setting={EFFORT_SETTING}
          value="medium"
          onPick={vi.fn()}
          onDismiss={vi.fn()}
        />,
      );
    });

    const menu = document.body.querySelector<HTMLElement>("[data-effort-menu]");
    expect(menu).not.toBeNull();
    expect(menu?.getAttribute("role")).toBe("menu");
    expect(menu?.getAttribute("aria-label")).toBe("Effort");

    const radios = [
      ...document.body.querySelectorAll<HTMLButtonElement>(
        '[data-effort-menu] [role="menuitemradio"]',
      ),
    ];
    expect(radios).toHaveLength(4);
    expect(radios.map((row) => row.textContent)).toEqual([
      "Low",
      "Medium",
      "High",
      "Max",
    ]);
    expect(radios.map((row) => row.getAttribute("aria-checked"))).toEqual([
      "false",
      "true",
      "false",
      "false",
    ]);
    expect(radios[1].querySelector("svg")).not.toBeNull();
    expect(radios[0].querySelector("svg")).toBeNull();
    expect(radios[3].getAttribute("data-effort-tone")).toBe("max");
    expect(radios[3].querySelector(".codex-effort-tile")).not.toBeNull();
  });

  it("calls onPick then onDismiss when an option is clicked", () => {
    const anchor = document.createElement("button");
    container.append(anchor);
    const calls: string[] = [];
    const onPick = vi.fn((next: string) => calls.push(`pick:${next}`));
    const onDismiss = vi.fn(() => calls.push("dismiss"));

    act(() => {
      root.render(
        <EffortMenu
          anchor={anchor}
          setting={EFFORT_SETTING}
          value="medium"
          onPick={onPick}
          onDismiss={onDismiss}
        />,
      );
    });

    const high = [
      ...document.body.querySelectorAll<HTMLButtonElement>(
        '[data-effort-menu] [role="menuitemradio"]',
      ),
    ].find((row) => row.textContent === "High")!;
    act(() => high.click());

    expect(calls).toEqual(["pick:high", "dismiss"]);
  });

  it("dismisses on Escape and outside click", () => {
    const anchor = document.createElement("button");
    container.append(anchor);
    const onDismiss = vi.fn();

    act(() => {
      root.render(
        <EffortMenu
          anchor={anchor}
          setting={EFFORT_SETTING}
          value="medium"
          onPick={vi.fn()}
          onDismiss={onDismiss}
        />,
      );
    });

    keyDown(window, "Escape");
    expect(onDismiss).toHaveBeenCalledTimes(1);

    act(() => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(onDismiss).toHaveBeenCalledTimes(2);
  });

  it("picks the next option on ArrowDown then Enter", () => {
    const anchor = document.createElement("button");
    container.append(anchor);
    const calls: string[] = [];
    const onPick = vi.fn((next: string) => calls.push(`pick:${next}`));
    const onDismiss = vi.fn(() => calls.push("dismiss"));

    act(() => {
      root.render(
        <EffortMenu
          anchor={anchor}
          setting={EFFORT_SETTING}
          value="medium"
          onPick={onPick}
          onDismiss={onDismiss}
        />,
      );
    });

    const menu = document.body.querySelector<HTMLElement>("[data-effort-menu]")!;
    keyDown(menu, "ArrowDown");
    keyDown(menu, "Enter");

    expect(calls).toEqual(["pick:high", "dismiss"]);
  });
});

describe("ModelPicker split chip", () => {
  it("opens only the effort menu from the effort chip and only the full menu from the model button", () => {
    const onSettingsChange = vi.fn();
    act(() => {
      root.render(
        <ModelPicker
          harness="grok"
          model="grok:grok-4.6"
          values={{ effort: "high" }}
          onChange={vi.fn()}
          onSettingsChange={onSettingsChange}
        />,
      );
    });

    const chip = container.querySelector<HTMLElement>("[data-model-chip]")!;
    const modelButton = chip.querySelector<HTMLButtonElement>(
      'button[aria-haspopup="menu"]:not([data-effort-chip])',
    )!;
    const effortChip = chip.querySelector<HTMLButtonElement>(
      "button[data-effort-chip]",
    )!;

    act(() => effortChip.click());
    expect(document.body.querySelector("[data-effort-menu]")).not.toBeNull();
    expect(
      document.body.querySelector('[aria-label="Model and settings"]'),
    ).toBeNull();
    expect(effortChip.getAttribute("aria-expanded")).toBe("true");

    act(() => modelButton.click());
    expect(
      document.body.querySelector('[aria-label="Model and settings"]'),
    ).not.toBeNull();
    expect(document.body.querySelector("[data-effort-menu]")).toBeNull();
    expect(effortChip.getAttribute("aria-expanded")).toBe("false");

    act(() => effortChip.click());
    expect(document.body.querySelector("[data-effort-menu]")).not.toBeNull();
    expect(
      document.body.querySelector('[aria-label="Model and settings"]'),
    ).toBeNull();

    const extraHigh = [
      ...document.body.querySelectorAll<HTMLButtonElement>(
        '[data-effort-menu] [role="menuitemradio"]',
      ),
    ].find((row) => row.textContent === "Extra High")!;
    act(() => extraHigh.click());
    expect(onSettingsChange).toHaveBeenCalledWith({ effort: "xhigh" });
    expect(document.body.querySelector("[data-effort-menu]")).toBeNull();
  });
});

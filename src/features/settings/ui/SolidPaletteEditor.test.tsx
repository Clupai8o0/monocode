// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  SOLID_AREAS,
  SOLID_AREA_LABELS,
  SOLID_DEFAULT_PALETTE,
  SOLID_PRESETS,
  isSolidPalette,
  solidScheme,
  type SolidPalette,
} from "../model/solidTheme";
import { SolidPaletteEditor } from "./SolidPaletteEditor";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(palette = SOLID_DEFAULT_PALETTE) {
  const onChange = vi.fn((next: SolidPalette) => {
    root.render(<SolidPaletteEditor palette={next} onChange={onChange} />);
  });
  act(() =>
    root.render(<SolidPaletteEditor palette={palette} onChange={onChange} />),
  );
  return onChange;
}

function buttons(selector: string) {
  return [
    ...container.querySelectorAll<HTMLButtonElement>(`button[${selector}]`),
  ];
}

function press(target: Element, key: string) {
  act(() => {
    target.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true }),
    );
  });
}

function hexInput() {
  return document.querySelector<HTMLInputElement>(
    '[role="dialog"] input[aria-label="Hex color"]',
  )!;
}

// happy-dom dispatches keydown without the browser's default text insertion.
function typeCharacter(input: HTMLInputElement, key: string) {
  act(() => {
    const event = new KeyboardEvent("keydown", {
      key,
      bubbles: true,
      cancelable: true,
    });
    if (!input.dispatchEvent(event)) return;
    const start = input.selectionStart!;
    const next =
      input.value.slice(0, start) +
      key +
      input.value.slice(input.selectionEnd!);
    const setter = Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!;
    setter.call(input, next);
    input.setSelectionRange(start + 1, start + 1);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

describe("SolidPaletteEditor", () => {
  it("labels the six preset strips and seven wells in palette order", () => {
    render();
    const group = container.querySelector('[role="radiogroup"]')!;
    expect(group.getAttribute("aria-label")).toBe("Solid palette");
    const radios = buttons('role="radio"');
    expect(radios).toHaveLength(SOLID_PRESETS.length);
    for (const [index, preset] of SOLID_PRESETS.entries()) {
      const radio = radios[index];
      expect(group.contains(radio)).toBe(true);
      expect(radio.getAttribute("aria-label")).toBe(preset.label);
      expect(radio.title).toBe(preset.label);
      expect(radio.children).toHaveLength(7);
    }
    const wells = buttons('aria-haspopup="dialog"');
    expect(wells).toHaveLength(7);
    for (const [index, area] of SOLID_AREAS.entries()) {
      const label = SOLID_AREA_LABELS[area];
      expect(wells[index].textContent).toBe(label);
      expect(wells[index].getAttribute("aria-label")).toBe(
        `${label} color, ${SOLID_DEFAULT_PALETTE[area]}`,
      );
      expect(wells[index].getAttribute("aria-expanded")).toBe("false");
    }
  });

  it("checks only the matching preset and keeps a tab stop for a custom palette", () => {
    const { palette } = SOLID_PRESETS[3];
    render(palette);
    const radios = buttons('role="radio"');
    expect(buttons('aria-checked="true"')).toEqual([radios[3]]);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([
      -1, -1, -1, 0, -1, -1,
    ]);
    render({ ...palette, pane: "#ffffff" });
    expect(buttons('aria-checked="true"')).toHaveLength(0);
    expect(radios.map((radio) => radio.tabIndex)).toEqual([
      0, -1, -1, -1, -1, -1,
    ]);
  });

  it("selects a copy of the clicked preset", () => {
    const onChange = render();
    const { palette } = SOLID_PRESETS[1];
    act(() => buttons('role="radio"')[1].click());
    expect(onChange).toHaveBeenCalledExactlyOnceWith(palette);
    expect(onChange.mock.calls[0][0]).not.toBe(palette);
  });

  it("shuffles to a valid dark palette", () => {
    const onChange = render();
    const shuffle = buttons('aria-label="Shuffle colors"')[0];
    expect(shuffle.textContent).toBe("Shuffle");
    act(() => shuffle.click());
    expect(onChange).toHaveBeenCalledTimes(1);
    const next = onChange.mock.calls[0][0];
    expect(isSolidPalette(next)).toBe(true);
    expect(solidScheme(next)).toBe("dark");
    expect(next).not.toEqual(SOLID_DEFAULT_PALETTE);
  });

  it("moves focus, selection and the tab stop with all four arrows, wrapping both ways", () => {
    const onChange = render();
    const radios = buttons('role="radio"');
    radios[0].focus();
    for (const [key, index] of [
      ["ArrowRight", 1],
      ["ArrowUp", 0],
      ["ArrowLeft", 5],
      ["ArrowDown", 0],
    ] as const) {
      press(document.activeElement!, key);
      expect(document.activeElement).toBe(radios[index]);
      expect(radios[index].tabIndex).toBe(0);
      expect(radios[index].getAttribute("aria-checked")).toBe("true");
      expect(onChange).toHaveBeenLastCalledWith(SOLID_PRESETS[index].palette);
    }
  });

  it("toggles the picker and switches between wells with only one dialog open", () => {
    const onChange = render();
    const [rail, sidebar] = buttons('aria-haspopup="dialog"');
    act(() => rail.click());
    expect(rail.getAttribute("aria-expanded")).toBe("true");
    expect(hexInput().value).toBe(SOLID_DEFAULT_PALETTE.rail);
    act(() => rail.click());
    expect(rail.getAttribute("aria-expanded")).toBe("false");
    expect(hexInput()).toBeNull();
    act(() => rail.click());
    act(() => sidebar.click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(rail.getAttribute("aria-expanded")).toBe("false");
    expect(sidebar.getAttribute("aria-expanded")).toBe("true");
    expect(hexInput().value).toBe(SOLID_DEFAULT_PALETTE.sidebar);
    expect(onChange).not.toHaveBeenCalled();
  });

  it("edits just the open well digit by digit and returns focus on Escape", async () => {
    const onChange = render();
    const rail = buttons('aria-haspopup="dialog"')[0];
    act(() => rail.click());
    await new Promise(requestAnimationFrame);
    const input = hexInput();
    expect(document.activeElement).toBe(input);
    for (const key of "#AbCD21") {
      typeCharacter(input, key);
      await Promise.resolve();
    }
    expect(input.value).toBe("#abcd21");
    expect(onChange).toHaveBeenCalledTimes(6);
    expect(onChange).toHaveBeenLastCalledWith({
      ...SOLID_DEFAULT_PALETTE,
      rail: "#abcd21",
    });
    expect(rail.getAttribute("aria-label")).toBe("Project rail color, #abcd21");
    expect(rail.getAttribute("aria-expanded")).toBe("true");
    press(input, "Escape");
    expect(hexInput()).toBeNull();
    expect(document.activeElement).toBe(rail);
  });

  it("resumes the settings tab order at the open well on Tab", async () => {
    render();
    const sidebar = buttons('aria-haspopup="dialog"')[1];
    act(() => sidebar.click());
    await new Promise(requestAnimationFrame);
    press(hexInput(), "Tab");
    expect(hexInput()).toBeNull();
    expect(document.activeElement).toBe(sidebar);
  });
});

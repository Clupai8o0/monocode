// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ContinueBusyPrompt } from "./ContinueBusyPrompt";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;
const onWait = vi.fn();
const onStop = vi.fn();
const onCancel = vi.fn();

function render() {
  act(() => {
    root.render(createElement(ContinueBusyPrompt, { target: "Claude Code", onWait, onStop, onCancel }));
  });
}

function buttons(): HTMLButtonElement[] {
  return [...container.querySelectorAll<HTMLButtonElement>("button")];
}

function key(target: Element, k: string, shift = false) {
  act(() => {
    target.dispatchEvent(new KeyboardEvent("keydown", { key: k, shiftKey: shift, bubbles: true, cancelable: true }));
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  onWait.mockReset();
  onStop.mockReset();
  onCancel.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
});

describe("ContinueBusyPrompt", () => {
  it("explains the running turn and names the target", () => {
    render();
    const box = container.querySelector("[data-continue-busy]");
    expect(box).not.toBeNull();
    expect(box?.getAttribute("role")).toBe("alertdialog");
    expect(container.textContent).toContain("A turn is running");
    expect(container.textContent).toContain("Claude Code");
    expect(buttons().map((b) => b.textContent?.trim())).toEqual(["Wait for it", "Stop and continue", "Cancel"]);
  });

  it("focuses Wait for it on mount", () => {
    render();
    act(() => {
      vi.runAllTimers();
    });
    expect(document.activeElement?.textContent?.trim()).toBe("Wait for it");
  });

  it("calls the matching handler on click", () => {
    render();
    const [wait, stop, cancel] = buttons();
    act(() => wait!.click());
    act(() => stop!.click());
    act(() => cancel!.click());
    expect(onWait).toHaveBeenCalledTimes(1);
    expect(onStop).toHaveBeenCalledTimes(1);
    expect(onCancel).toHaveBeenCalledTimes(1);
  });

  it("moves focus with arrow keys, wrapping", () => {
    render();
    const list = buttons();
    act(() => list[0]!.focus());
    key(list[0]!, "ArrowRight");
    expect(document.activeElement).toBe(list[1]);
    key(list[1]!, "ArrowDown");
    expect(document.activeElement).toBe(list[2]);
    key(list[2]!, "ArrowRight");
    expect(document.activeElement).toBe(list[0]);
    key(list[0]!, "ArrowLeft");
    expect(document.activeElement).toBe(list[2]);
    key(list[2]!, "ArrowUp");
    expect(document.activeElement).toBe(list[1]);
  });

  it("cancels on Escape and stops the event reaching outer menus", () => {
    render();
    const outer = vi.fn();
    document.body.addEventListener("keydown", outer);
    const list = buttons();
    key(list[1]!, "Escape");
    expect(onCancel).toHaveBeenCalledTimes(1);
    expect(outer).not.toHaveBeenCalled();
  });

  it("does not let Enter or arrows bubble to the model list", () => {
    render();
    const outer = vi.fn();
    document.body.addEventListener("keydown", outer);
    const list = buttons();
    key(list[0]!, "ArrowDown");
    key(list[0]!, "Enter");
    expect(outer).not.toHaveBeenCalled();
  });
});

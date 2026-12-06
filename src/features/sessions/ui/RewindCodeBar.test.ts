// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { CodeRewind } from "../model/session";
import { RewindCodeBar } from "./RewindCodeBar";

let container: HTMLDivElement;
let root: Root;

const rewind: CodeRewind = { undoId: "u1", messageNumber: 2, files: 3 };

function render(props: Parameters<typeof RewindCodeBar>[0]) {
  act(() => root.render(createElement(RewindCodeBar, props)));
}

const button = (label: string) =>
  [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent === label || el.getAttribute("aria-label") === label,
  );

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

describe("RewindCodeBar", () => {
  it("renders nothing without a rewind", () => {
    render({ rewind: undefined, onUndo: vi.fn(), onDismiss: vi.fn() });
    expect(container.innerHTML).toBe("");
  });

  it("says where the code went back to and calls undo", async () => {
    const onUndo = vi.fn(async () => undefined);
    render({ rewind, onUndo, onDismiss: vi.fn() });
    expect(container.textContent).toContain(
      "Code rewound to before message 2 · 3 files",
    );
    await act(async () => {
      button("Undo")!.click();
    });
    expect(onUndo).toHaveBeenCalledTimes(1);
  });

  it("uses the singular for one file", () => {
    render({ rewind: { ...rewind, files: 1 } });
    expect(container.textContent).toContain("before message 2 · 1 file");
  });

  it("closes with the ✕", () => {
    const onDismiss = vi.fn();
    render({ rewind, onUndo: vi.fn(), onDismiss });
    act(() => button("Dismiss")!.click());
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it("disables undo while the chat is busy", () => {
    const onUndo = vi.fn();
    render({ rewind, busy: true, onUndo });
    const undo = button("Undo")!;
    expect(undo.disabled).toBe(true);
    act(() => undo.click());
    expect(onUndo).not.toHaveBeenCalled();
  });

  it("shows an undo failure in plain words", async () => {
    render({
      rewind,
      onUndo: vi.fn(async () => {
        throw new Error("the undo point is gone");
      }),
    });
    await act(async () => {
      button("Undo")!.click();
    });
    expect(container.querySelector("[role='alert']")?.textContent).toBe(
      "Couldn’t undo the rewind: the undo point is gone",
    );
  });
});

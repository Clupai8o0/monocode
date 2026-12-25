// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadChecklistCollapsed,
  resetChecklistCollapsedForTest,
  saveChecklistCollapsed,
} from "../model/collapsed";
import { ChecklistPane } from "./ChecklistPane";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetChecklistCollapsedForTest();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

const STEPS = {
  title: "Before merge",
  items: [
    { text: "Run tests", done: true, who: "you" },
    { text: "Review diff", done: false },
  ],
};

function foldButton(): HTMLButtonElement {
  return container.querySelector<HTMLButtonElement>("[data-checklist-fold]")!;
}

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ChecklistPane", () => {
  it("renders nothing without items", () => {
    act(() => {
      root.render(<ChecklistPane checklist={undefined} onToggle={() => {}} />);
    });
    expect(container.querySelector("[data-checklist-pane]")).toBeNull();
  });

  it("shows progress and toggles items", () => {
    const onToggle = vi.fn();
    act(() => {
      root.render(
        <ChecklistPane
          checklist={{
            title: "Before merge",
            items: [
              { text: "Run tests", done: true, who: "you" },
              { text: "Review diff", done: false },
            ],
          }}
          onToggle={onToggle}
        />,
      );
    });
    const pane = container.querySelector("[data-checklist-pane]")!;
    expect(pane.textContent).toContain("Before merge");
    expect(pane.textContent).toContain("1 of 2 done");

    const rows = pane.querySelectorAll("[data-checklist-item]");
    expect(rows[0]?.getAttribute("data-done")).toBe("");
    expect(rows[1]?.hasAttribute("data-done")).toBe(false);

    const checkbox = rows[1]?.querySelector("input") as HTMLInputElement;
    act(() => checkbox.click());
    expect(onToggle).toHaveBeenCalledWith(1);
  });

  it("folds to a strip that keeps the count, and opens again", () => {
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
    });
    expect(foldButton().getAttribute("aria-expanded")).toBe("true");

    act(() => foldButton().click());
    const pane = container.querySelector("[data-checklist-pane]")!;
    expect(pane.hasAttribute("data-collapsed")).toBe(true);
    expect(pane.querySelectorAll("[data-checklist-item]")).toHaveLength(0);
    expect(pane.textContent).toBe("1/2");
    expect(foldButton().getAttribute("aria-expanded")).toBe("false");
    expect(foldButton().getAttribute("aria-label")).toBe(
      "Show checklist, 1 of 2 done",
    );
    expect(document.activeElement).toBe(foldButton());
    expect(localStorage.getItem("monocode.checklistCollapsed")).toBe("1");

    act(() => foldButton().click());
    const open = container.querySelector("[data-checklist-pane]")!;
    expect(open.hasAttribute("data-collapsed")).toBe(false);
    expect(open.querySelectorAll("[data-checklist-item]")).toHaveLength(2);
    expect(document.activeElement).toBe(foldButton());
    expect(localStorage.getItem("monocode.checklistCollapsed")).toBe("0");
  });

  it("starts folded when it was left folded", () => {
    localStorage.setItem("monocode.checklistCollapsed", "1");
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
    });
    expect(
      container
        .querySelector("[data-checklist-pane]")!
        .hasAttribute("data-collapsed"),
    ).toBe(true);
  });

  it("folds every open pane together", () => {
    const second = document.createElement("div");
    document.body.append(second);
    const secondRoot = createRoot(second);
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
      secondRoot.render(
        <ChecklistPane checklist={STEPS} onToggle={() => {}} />,
      );
    });
    act(() => foldButton().click());
    expect(
      second
        .querySelector("[data-checklist-pane]")!
        .hasAttribute("data-collapsed"),
    ).toBe(true);
    // Only the pane that was clicked takes the keyboard.
    expect(second.contains(document.activeElement)).toBe(false);
    act(() => secondRoot.unmount());
    second.remove();
  });

  it("still folds when storage is blocked", () => {
    const blocked = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
    });
    act(() => foldButton().click());
    expect(loadChecklistCollapsed()).toBe(true);
    expect(
      container
        .querySelector("[data-checklist-pane]")!
        .hasAttribute("data-collapsed"),
    ).toBe(true);
    blocked.mockRestore();
    saveChecklistCollapsed(false);
  });
});

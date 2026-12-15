// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ChecklistPane } from "./ChecklistPane";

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
});
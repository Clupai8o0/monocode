// @vitest-environment happy-dom
import { act } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { AccessPicker } from "./AccessPicker";

it("announces the highlighted option while focus stays on the access list", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onChange = vi.fn();
  try {
    act(() =>
      root.render(<AccessPicker value="supervised" onChange={onChange} />),
    );
    act(() => container.querySelector("button")!.click());
    const list = document.querySelector("[data-access-picker]")!;
    const options = list.querySelectorAll('[role="option"]');
    const activeOption = () =>
      document.getElementById(list.getAttribute("aria-activedescendant")!);
    const press = (key: string) => {
      act(() => {
        list.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true }),
        );
      });
    };
    expect(document.activeElement).toBe(list);
    expect(activeOption()).toBe(options[0]);
    press("ArrowDown");
    expect(document.activeElement).toBe(list);
    expect(activeOption()).toBe(options[1]);
    expect(options[0].getAttribute("aria-selected")).toBe("true");
    expect(onChange).not.toHaveBeenCalled();
    press("ArrowUp");
    expect(activeOption()).toBe(options[0]);
    press("ArrowDown");
    press("Enter");
    expect(onChange).toHaveBeenCalledWith("auto-accept-edits");
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

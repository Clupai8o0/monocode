// @vitest-environment happy-dom
import { act, createElement, useState } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useMovableControls } from "./MovableControls";
import { NeedsYouControl } from "./NeedsYouControl";

function Counter() {
  const [count, setCount] = useState(0);
  return createElement("button", { onClick: () => setCount(count + 1) }, count);
}

const bellProps = {
  items: [],
  count: 0,
  doneIds: new Set<string>(),
  lookup: () => undefined,
  onOpenSession: () => {},
};

function Shell({ at, bell }: { at: "a" | "b" | "none"; bell?: boolean }) {
  const { slot, mount } = useMovableControls();
  return createElement("div", null,
    mount(bell ? createElement(NeedsYouControl, bellProps) : createElement(Counter)),
    createElement("section", { id: "a" }, at === "a" ? slot : null),
    createElement("section", { id: "b" }, at === "b" ? slot : null));
}

it("keeps one copy and its state while the controls change place", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (at: "a" | "b" | "none") =>
    act(() => root.render(createElement(Shell, { at })));
  const seen = () =>
    [...container.querySelectorAll("button")].map(
      (button) => `${button.closest("section")?.id}:${button.textContent}`,
    );
  try {
    show("a");
    act(() => container.querySelector("button")!.click());
    expect(seen()).toEqual(["a:1"]);
    show("b");
    expect(seen()).toEqual(["b:1"]);
    show("none");
    expect(seen()).toEqual([]);
    show("a");
    act(() => container.querySelector("button")!.click());
    expect(seen()).toEqual(["a:2"]);
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

it.each(["b", "none"] as const)("closes the bell's list when the bell goes to %s", (to) => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const show = (at: "a" | "b" | "none") =>
    act(() => root.render(createElement(Shell, { at, bell: true })));
  const expanded = () =>
    container.querySelector("[data-needs-you-button]")?.getAttribute("aria-expanded");
  try {
    show("a");
    act(() => container.querySelector<HTMLElement>("[data-needs-you-button]")!.click());
    expect(expanded()).toBe("true");
    show("a");
    expect(expanded()).toBe("true");
    show(to);
    if (to === "b") expect(expanded()).toBe("false");
    show("a");
    expect(expanded()).toBe("false");
  } finally {
    act(() => root.unmount());
    container.remove();
    vi.unstubAllGlobals();
  }
});

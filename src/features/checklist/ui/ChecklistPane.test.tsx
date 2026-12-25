// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadChecklistCollapsed,
  resetChecklistCollapsedForTest,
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

const MIXED = {
  title: "Release",
  items: [
    { text: "Run build", done: true, who: "agent" },
    { text: "Approve", done: false, who: "you", group: "Before" },
    { text: "Sign off", done: false, group: "Before" },
    { text: "Tell the team", done: false, who: "Priya", group: "After" },
  ],
};

function stepTexts(scope: Element): string[] {
  return [...scope.querySelectorAll("[data-checklist-item] button")].map(
    (button) => button.textContent ?? "",
  );
}

function stepButton(text: string): HTMLButtonElement {
  const found = [
    ...container.querySelectorAll<HTMLButtonElement>(
      "[data-checklist-item] button",
    ),
  ].find((button) => button.textContent?.startsWith(text));
  if (!found) throw new Error(`no step "${text}"`);
  return found;
}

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
  });

  it("follows a fold made in another window", () => {
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
    });
    const pane = () => container.querySelector("[data-checklist-pane]")!;
    const fromOtherWindow = (key: string | null, value: string) =>
      act(() => {
        localStorage.setItem("monocode.checklistCollapsed", value);
        window.dispatchEvent(
          Object.assign(new Event("storage"), { key, newValue: value }),
        );
      });
    fromOtherWindow("monocode.checklistCollapsed", "1");
    expect(pane().hasAttribute("data-collapsed")).toBe(true);
    // Another setting changing is not ours to react to.
    act(() => {
      localStorage.setItem("monocode.checklistCollapsed", "0");
      window.dispatchEvent(
        Object.assign(new Event("storage"), { key: "monocode.other" }),
      );
    });
    expect(pane().hasAttribute("data-collapsed")).toBe(true);
    fromOtherWindow("monocode.checklistCollapsed", "0");
    expect(pane().hasAttribute("data-collapsed")).toBe(false);
  });

  it("catches up on a fold made while no pane was showing", () => {
    const show = () =>
      act(() => {
        root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
      });
    const pane = () => container.querySelector("[data-checklist-pane]")!;
    show();
    expect(pane().hasAttribute("data-collapsed")).toBe(false);
    // No pane on screen: nothing hears the other window fold it.
    act(() => root.render(null));
    localStorage.setItem("monocode.checklistCollapsed", "1");
    window.dispatchEvent(
      Object.assign(new Event("storage"), {
        key: "monocode.checklistCollapsed",
      }),
    );
    show();
    expect(pane().hasAttribute("data-collapsed")).toBe(true);
  });

  it("keeps a fold that could not be saved when the pane comes back", () => {
    const blocked = vi
      .spyOn(Storage.prototype, "setItem")
      .mockImplementation(() => {
        throw new Error("blocked");
      });
    const show = () =>
      act(() => {
        root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
      });
    show();
    act(() => foldButton().click());
    act(() => root.render(null));
    show();
    const pane = () => container.querySelector("[data-checklist-pane]")!;
    expect(pane().hasAttribute("data-collapsed")).toBe(true);
    // Another window then saves its own choice while no pane is showing:
    // that is newer, so it wins.
    blocked.mockRestore();
    act(() => root.render(null));
    localStorage.setItem("monocode.checklistCollapsed", "0");
    show();
    expect(pane().hasAttribute("data-collapsed")).toBe(false);
  });

  it("keeps an unsaved fold when storage could not even be read", () => {
    const real = globalThis.localStorage;
    const refuse = () => {
      throw new Error("blocked");
    };
    vi.stubGlobal("localStorage", { getItem: refuse, setItem: refuse });
    const show = () =>
      act(() => {
        root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
      });
    show();
    act(() => foldButton().click());
    act(() => root.render(null));
    // Storage works again and holds nothing: that is not a newer choice.
    vi.stubGlobal("localStorage", real);
    expect(localStorage.getItem("monocode.checklistCollapsed")).toBeNull();
    show();
    expect(
      container
        .querySelector("[data-checklist-pane]")!
        .hasAttribute("data-collapsed"),
    ).toBe(true);
  });

  it("shows the user's steps apart from the agent's, under their headings", () => {
    act(() => {
      root.render(<ChecklistPane checklist={MIXED} onToggle={() => {}} />);
    });
    const sections = [
      ...container.querySelectorAll<HTMLElement>("[data-checklist-owner]"),
    ];
    expect(sections.map((section) => section.dataset.checklistOwner)).toEqual([
      "you",
      "agent",
    ]);
    expect(sections[0].querySelector("h3")?.textContent).toBe("Yours0/3");
    expect(sections[1].querySelector("h3")?.textContent).toBe("Agent's1/1");
    const groups = [
      ...sections[0].querySelectorAll<HTMLElement>("[data-checklist-group]"),
    ];
    expect(groups.map((group) => group.dataset.checklistGroup)).toEqual([
      "Before",
      "After",
    ]);
    expect(groups[0].querySelector("h4")?.textContent).toBe("Before");
    expect(stepTexts(groups[0])).toEqual(["Approve", "Sign off"]);
    // "you" and "agent" are said by the headings; another name still shows.
    expect(stepTexts(groups[1])).toEqual(["Tell the teamPriya"]);
    expect(stepTexts(sections[1])).toEqual(["Run build"]);
    expect(container.textContent).toContain("1 of 4 done");
  });

  it("has no owner headings when every step is the user's", () => {
    act(() => {
      root.render(<ChecklistPane checklist={STEPS} onToggle={() => {}} />);
    });
    expect(container.querySelector("h3")).toBeNull();
    expect(container.querySelector("h4")).toBeNull();
    // Unsplit, the owner tag stays beside its step.
    expect(stepTexts(container)).toEqual(["Run testsyou", "Review diff"]);
  });

  it("ticks the right step whatever order it shows in", () => {
    const onToggle = vi.fn();
    act(() => {
      root.render(<ChecklistPane checklist={MIXED} onToggle={onToggle} />);
    });
    act(() => stepButton("Run build").click());
    act(() => stepButton("Tell the team").click());
    expect(onToggle.mock.calls).toEqual([[0], [3]]);
  });

  it("moves a step among its heading's steps with Alt and the arrows", () => {
    const onReorder = vi.fn();
    act(() => {
      root.render(
        <ChecklistPane
          checklist={MIXED}
          onToggle={() => {}}
          onReorder={onReorder}
        />,
      );
    });
    const press = (text: string, key: string, altKey = true) =>
      act(() => {
        stepButton(text).dispatchEvent(
          new KeyboardEvent("keydown", { key, altKey, bubbles: true }),
        );
      });
    press("Sign off", "ArrowUp");
    // Places in the list, first to last: "Sign off" (2) now leads "Approve" (1).
    expect(onReorder).toHaveBeenLastCalledWith([2, 1]);
    press("Approve", "ArrowDown");
    expect(onReorder).toHaveBeenLastCalledWith([2, 1]);
    expect(onReorder).toHaveBeenCalledTimes(2);
    // Already first, a lone step, or no Alt: nothing moves.
    press("Approve", "ArrowUp");
    press("Tell the team", "ArrowDown");
    press("Sign off", "ArrowUp", false);
    expect(onReorder).toHaveBeenCalledTimes(2);
  });

  it("shows steps in the order they were dragged to and keeps the keyboard there", () => {
    const dragged = {
      ...MIXED,
      items: MIXED.items.map((item, index) =>
        index === 1 ? { ...item, rank: 1 } : index === 2 ? { ...item, rank: 0 } : item,
      ),
    };
    const onReorder = vi.fn();
    const render = (checklist: typeof MIXED) =>
      act(() => {
        root.render(
          <ChecklistPane
            checklist={checklist}
            onToggle={() => {}}
            onReorder={onReorder}
          />,
        );
      });
    render(MIXED);
    stepButton("Sign off").focus();
    act(() => {
      stepButton("Sign off").dispatchEvent(
        new KeyboardEvent("keydown", { key: "ArrowUp", altKey: true, bubbles: true }),
      );
    });
    // Moving a row in the page can drop the keyboard from it; the pane has
    // to put it back.
    stepButton("Sign off").blur();
    expect(document.activeElement).not.toBe(stepButton("Sign off"));
    render(dragged);
    const before = container.querySelector<HTMLElement>(
      '[data-checklist-group="Before"]',
    )!;
    expect(stepTexts(before)).toEqual(["Sign off", "Approve"]);
    expect(document.activeElement).toBe(stepButton("Sign off"));
  });

  /** happy-dom lays nothing out: give the "Before" rows a place, 30px apart. */
  function layOutBeforeRows() {
    const rows = [
      ...container.querySelectorAll<HTMLElement>(
        '[data-checklist-group="Before"] [data-checklist-item]',
      ),
    ];
    rows.forEach((row, at) => {
      row.getBoundingClientRect = () =>
        ({
          top: at * 30,
          bottom: at * 30 + 20,
          height: 20,
          left: 0,
          right: 200,
          width: 200,
        }) as DOMRect;
      row.setPointerCapture = () => {};
      row.hasPointerCapture = () => false;
    });
  }

  function pointer(target: EventTarget, type: string, clientY: number) {
    act(() => {
      target.dispatchEvent(
        Object.assign(new Event(type, { bubbles: true }), {
          button: 0,
          buttons: 1,
          pointerId: 1,
          pointerType: "mouse",
          clientX: 10,
          clientY,
        }),
      );
    });
  }

  it("moves a step by dragging it past the next one, without ticking it", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const onReorder = vi.fn();
    const onToggle = vi.fn();
    act(() => {
      root.render(
        <ChecklistPane
          checklist={MIXED}
          onToggle={onToggle}
          onReorder={onReorder}
        />,
      );
    });
    layOutBeforeRows();
    pointer(stepButton("Approve"), "pointerdown", 10);
    pointer(window, "pointermove", 38);
    pointer(window, "pointerup", 38);
    // Places in the list, first to last: "Approve" (1) now follows "Sign off" (2).
    expect(onReorder).toHaveBeenCalledTimes(1);
    expect(onReorder).toHaveBeenLastCalledWith([2, 1]);
    // The click that ends the drag does not tick the step.
    act(() => stepButton("Approve").click());
    expect(onToggle).not.toHaveBeenCalled();
  });

  it("does not drag from the tick box", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true }));
    const onReorder = vi.fn();
    act(() => {
      root.render(
        <ChecklistPane
          checklist={MIXED}
          onToggle={() => {}}
          onReorder={onReorder}
        />,
      );
    });
    // Same layout as the drag above: only the tick box stops this one.
    layOutBeforeRows();
    const box = container.querySelector<HTMLElement>(
      '[data-checklist-group="Before"] input[type="checkbox"]',
    )!;
    pointer(box, "pointerdown", 10);
    pointer(window, "pointermove", 38);
    pointer(window, "pointerup", 38);
    expect(onReorder).not.toHaveBeenCalled();
  });

  it("cannot move steps without a reorder handler", () => {
    act(() => {
      root.render(<ChecklistPane checklist={MIXED} onToggle={() => {}} />);
    });
    expect(stepButton("Approve").hasAttribute("aria-keyshortcuts")).toBe(false);
  });
});

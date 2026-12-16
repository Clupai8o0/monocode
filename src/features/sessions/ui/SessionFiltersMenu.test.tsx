// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HarnessId } from "../model/session";
import {
  DEFAULT_SESSION_SIDEBAR_FILTERS,
  type SessionSidebarFilters,
} from "../model/sessionFilters";
import { SessionFiltersMenu } from "./SessionFiltersMenu";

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
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function menu() {
  return document.body.querySelector<HTMLElement>(
    '[role="menu"][aria-label="Filter sessions"]',
  );
}

function checkboxItem(label: string) {
  return [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      '[role="menu"][aria-label="Filter sessions"] [role="menuitemcheckbox"]',
    ),
  ].find((item) => item.textContent?.trim() === label);
}

function clearButton() {
  return [
    ...document.body.querySelectorAll<HTMLButtonElement>(
      '[role="menu"][aria-label="Filter sessions"] [role="menuitem"]',
    ),
  ].find((item) => item.textContent?.trim() === "Clear filters");
}

function mountMenu(options: {
  filters?: SessionSidebarFilters;
  harnesses?: HarnessId[];
  onClose?: () => void;
} = {}) {
  let current = options.filters ?? DEFAULT_SESSION_SIDEBAR_FILTERS;
  const harnesses = options.harnesses ?? ["claude", "codex", "grok"];
  const onClose = options.onClose ?? vi.fn();
  const onChange = vi.fn((next: SessionSidebarFilters) => {
    current = next;
    render();
  });

  function render() {
    root.render(
      <SessionFiltersMenu
        x={24}
        y={48}
        harnesses={harnesses}
        filters={current}
        onChange={onChange}
        onClose={onClose}
      />,
    );
  }

  act(render);
  return {
    getFilters: () => current,
    onChange,
    onClose,
  };
}

describe("SessionFiltersMenu", () => {
  it("toggles multiple providers independently via hiddenHarnesses", () => {
    const { getFilters, onChange, onClose } = mountMenu({
      harnesses: ["claude", "codex", "grok"],
    });

    expect(checkboxItem("Claude Code")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(checkboxItem("Codex")?.getAttribute("aria-checked")).toBe("true");
    expect(checkboxItem("Grok Build")?.getAttribute("aria-checked")).toBe(
      "true",
    );

    act(() => checkboxItem("Codex")!.click());
    expect(getFilters().hiddenHarnesses).toEqual(["codex"]);
    expect(checkboxItem("Codex")?.getAttribute("aria-checked")).toBe("false");
    expect(checkboxItem("Claude Code")?.getAttribute("aria-checked")).toBe(
      "true",
    );

    act(() => checkboxItem("Grok Build")!.click());
    expect(getFilters().hiddenHarnesses).toEqual(["codex", "grok"]);
    expect(checkboxItem("Grok Build")?.getAttribute("aria-checked")).toBe(
      "false",
    );

    act(() => checkboxItem("Codex")!.click());
    expect(getFilters().hiddenHarnesses).toEqual(["grok"]);
    expect(checkboxItem("Codex")?.getAttribute("aria-checked")).toBe("true");
    expect(onChange).toHaveBeenCalledTimes(3);
    expect(onClose).not.toHaveBeenCalled();
  });

  it("switches the active time filter option", () => {
    const { getFilters, onClose } = mountMenu();

    expect(checkboxItem("All time")?.getAttribute("aria-checked")).toBe("true");
    expect(checkboxItem("Today")?.getAttribute("aria-checked")).toBe("false");
    expect(checkboxItem("Last 7 days")?.getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(checkboxItem("Last 30 days")?.getAttribute("aria-checked")).toBe(
      "false",
    );

    act(() => checkboxItem("Last 7 days")!.click());
    expect(getFilters().time).toBe("7d");
    expect(checkboxItem("Last 7 days")?.getAttribute("aria-checked")).toBe(
      "true",
    );
    expect(checkboxItem("All time")?.getAttribute("aria-checked")).toBe(
      "false",
    );

    act(() => checkboxItem("Today")!.click());
    expect(getFilters().time).toBe("today");
    expect(checkboxItem("Today")?.getAttribute("aria-checked")).toBe("true");
    expect(checkboxItem("Last 7 days")?.getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(onClose).not.toHaveBeenCalled();
  });

  it("toggles archived sessions and closes the menu", () => {
    const { getFilters, onClose } = mountMenu();

    expect(checkboxItem("Archived")?.getAttribute("aria-checked")).toBe(
      "false",
    );

    act(() => checkboxItem("Archived")!.click());
    expect(getFilters().showArchived).toBe(true);
    expect(checkboxItem("Archived")?.getAttribute("aria-checked")).toBe("true");
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => checkboxItem("Archived")!.click());
    expect(getFilters().showArchived).toBe(false);
    expect(checkboxItem("Archived")?.getAttribute("aria-checked")).toBe(
      "false",
    );
    expect(onClose).toHaveBeenCalledTimes(2);
  });

  it("shows Clear filters when narrowed and resets back to defaults", () => {
    const { getFilters, onChange } = mountMenu();
    expect(clearButton()).toBeUndefined();

    act(() => checkboxItem("Codex")!.click());
    act(() => checkboxItem("Last 30 days")!.click());
    act(() => checkboxItem("Working")!.click());
    expect(clearButton()).toBeDefined();

    act(() => clearButton()!.click());
    expect(onChange).toHaveBeenLastCalledWith(DEFAULT_SESSION_SIDEBAR_FILTERS);
    expect(getFilters()).toEqual(DEFAULT_SESSION_SIDEBAR_FILTERS);
    expect(clearButton()).toBeUndefined();
  });

  it("closes on outside click and Escape", () => {
    const onClose = vi.fn();
    mountMenu({ onClose });

    act(() => {
      menu()!.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      document.body.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: "Escape",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CloseUnmergedDialog, unmergedWorkText } from "./CloseUnmergedDialog";

let container: HTMLDivElement;
let root: Root;

const handlers = () => ({
  onMerge: vi.fn(),
  onKeep: vi.fn(),
  onDiscard: vi.fn(),
  onCancel: vi.fn(),
});

function render(open: boolean, props = handlers()) {
  act(() =>
    root.render(
      createElement(CloseUnmergedDialog, {
        open,
        branch: "mc/fix-login",
        target: "main",
        ahead: 2,
        dirty: true,
        ...props,
      }),
    ),
  );
  return props;
}

const button = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent === text,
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

describe("CloseUnmergedDialog", () => {
  it("renders nothing while closed", () => {
    render(false);
    expect(document.querySelector("[data-close-unmerged]")).toBeNull();
  });

  it("focuses Merge back by default", () => {
    render(true);
    const merge = document.querySelector("[data-close-unmerged-merge]");
    expect(merge?.textContent).toBe("Merge back");
    expect(document.activeElement).toBe(merge);
  });

  it("says what is unmerged and that Discard keeps the commits", () => {
    render(true);
    const text = document.querySelector("[data-close-unmerged]")!.textContent;
    expect(text).toContain(
      "mc/fix-login has 2 commits and uncommitted changes not merged into main.",
    );
    expect(text).toContain(
      "Discard removes the worktree and its uncommitted changes; commits stay on mc/fix-login.",
    );
    expect(
      document.querySelector<HTMLButtonElement>("[data-close-unmerged-discard]")
        ?.title,
    ).toBe("Remove the worktree and its uncommitted changes");
  });

  it("calls the matching handler for each choice", () => {
    const props = render(true);
    act(() => button("Merge back")!.click());
    act(() => button("Keep branch")!.click());
    act(() => button("Discard")!.click());
    act(() => button("Cancel")!.click());
    expect(props.onMerge).toHaveBeenCalledTimes(1);
    expect(props.onKeep).toHaveBeenCalledTimes(1);
    expect(props.onDiscard).toHaveBeenCalledTimes(1);
    expect(props.onCancel).toHaveBeenCalledTimes(1);
  });

  it("words the work plainly", () => {
    expect(unmergedWorkText(1, false)).toBe("1 commit");
    expect(unmergedWorkText(0, true)).toBe("uncommitted changes");
    expect(unmergedWorkText(3, true)).toBe("3 commits and uncommitted changes");
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DiskChangeBar, type DiskChangeBarProps } from "./DiskChangeBar";

let container: HTMLDivElement;
let root: Root;

function renderBar(
  overrides: Partial<Omit<DiskChangeBarProps, "onReload" | "onKeepMine">> = {},
) {
  const onReload = vi.fn<() => void>();
  const onKeepMine = vi.fn<() => void>();
  const props: DiskChangeBarProps = {
    kind: "changed",
    fileName: "notes.md",
    dirty: true,
    busy: false,
    onReload,
    onKeepMine,
    ...overrides,
  };
  act(() => {
    root.render(createElement(DiskChangeBar, props));
  });
  return { ...props, onReload, onKeepMine };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("DiskChangeBar", () => {
  it("renders changed-on-disk copy with unsaved edits note and both buttons when dirty", () => {
    renderBar({ kind: "changed", fileName: "notes.md", dirty: true });

    const bar = container.querySelector<HTMLElement>("[data-disk-change-bar]");
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("role")).toBe("alert");
    expect(bar?.querySelector("strong")?.textContent).toBe("notes.md");
    expect(bar?.textContent).toContain(
      "notes.md changed on disk. Your unsaved edits are kept until you choose.",
    );

    const reloadBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="reload"]',
    );
    const keepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    );
    expect(reloadBtn).not.toBeNull();
    expect(reloadBtn?.textContent).toBe("Reload");
    expect(reloadBtn?.title).toBe(
      "Drop your edits and load the version on disk",
    );
    expect(keepBtn).not.toBeNull();
    expect(keepBtn?.textContent).toBe("Keep mine");
    expect(keepBtn?.title).toBe("Save your version over the one on disk");
  });

  it("omits the unsaved edits sentence when changed and not dirty", () => {
    renderBar({ kind: "changed", fileName: "notes.md", dirty: false });

    const bar = container.querySelector<HTMLElement>("[data-disk-change-bar]");
    expect(bar?.textContent).toContain("notes.md changed on disk.");
    expect(bar?.textContent).not.toContain("Your unsaved edits are kept");
  });

  it("renders deleted-on-disk copy with Save again and no Reload button", () => {
    renderBar({ kind: "deleted", fileName: "draft.txt", dirty: true });

    const bar = container.querySelector<HTMLElement>("[data-disk-change-bar]");
    expect(bar).not.toBeNull();
    expect(bar?.getAttribute("role")).toBe("alert");
    expect(bar?.querySelector("strong")?.textContent).toBe("draft.txt");
    expect(bar?.textContent).toContain("draft.txt was deleted on disk.");

    expect(
      container.querySelector('button[data-action="reload"]'),
    ).toBeNull();
    const saveAgainBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    );
    expect(saveAgainBtn).not.toBeNull();
    expect(saveAgainBtn?.textContent).toBe("Save again");
  });

  it("invokes onReload and onKeepMine when clicked", () => {
    const props = renderBar({ kind: "changed", busy: false });

    const reloadBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="reload"]',
    )!;
    const keepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    )!;

    act(() => reloadBtn.click());
    expect(props.onReload).toHaveBeenCalledOnce();
    expect(props.onKeepMine).not.toHaveBeenCalled();

    act(() => keepBtn.click());
    expect(props.onKeepMine).toHaveBeenCalledOnce();
    expect(props.onReload).toHaveBeenCalledOnce();
  });

  it("invokes onKeepMine when Save again is clicked in deleted state", () => {
    const props = renderBar({ kind: "deleted", busy: false });

    const saveAgainBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    )!;
    act(() => saveAgainBtn.click());

    expect(props.onKeepMine).toHaveBeenCalledOnce();
    expect(props.onReload).not.toHaveBeenCalled();
  });

  it("disables both buttons and blocks clicks while busy", () => {
    const props = renderBar({ kind: "changed", busy: true });

    const reloadBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="reload"]',
    )!;
    const keepBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    )!;

    expect(reloadBtn.disabled).toBe(true);
    expect(keepBtn.disabled).toBe(true);
    expect(reloadBtn.className).toContain("opacity-50");
    expect(keepBtn.className).toContain("opacity-50");

    act(() => {
      reloadBtn.click();
      keepBtn.click();
    });
    expect(props.onReload).not.toHaveBeenCalled();
    expect(props.onKeepMine).not.toHaveBeenCalled();
  });

  it("disables Save again while busy in deleted state", () => {
    const props = renderBar({ kind: "deleted", busy: true });

    const saveAgainBtn = container.querySelector<HTMLButtonElement>(
      'button[data-action="keep-mine"]',
    )!;
    expect(saveAgainBtn.disabled).toBe(true);
    expect(saveAgainBtn.className).toContain("opacity-50");

    act(() => saveAgainBtn.click());
    expect(props.onKeepMine).not.toHaveBeenCalled();
  });
});

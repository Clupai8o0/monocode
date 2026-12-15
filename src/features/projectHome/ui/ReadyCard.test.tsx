// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ReadyItem } from "../model/types";

vi.mock("../model/readyList", () => ({
  useReadyItems: vi.fn(),
}));

vi.mock("./ReadyList", () => ({
  ReadyList: ({ items }: { items: ReadyItem[] }) => (
    <div data-ready-list-mock>{items.length} items</div>
  ),
}));

import { useReadyItems } from "../model/readyList";
import { ReadyCard } from "./ReadyCard";

const mockedUse = vi.mocked(useReadyItems);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mockedUse.mockReset();
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ReadyCard", () => {
  it("renders nothing when there are no ready items", () => {
    mockedUse.mockReturnValue([]);
    act(() => {
      root.render(<ReadyCard sessionId="s1" project="/p" />);
    });
    expect(container.querySelector("[data-ready-card]")).toBeNull();
  });

  it("shows count and project home action", () => {
    mockedUse.mockReturnValue([
      {
        id: "r1",
        project: "/p",
        title: "Task",
        launch: {
          prompt: "x",
          cwd: "/p",
          harness: "claude",
          reveal: false,
        },
        reason: "suggested",
        addedAt: 1,
      },
    ]);
    const onOpenProjectHome = vi.fn();
    act(() => {
      root.render(
        <ReadyCard
          sessionId="lead-1"
          project="/p"
          onOpenProjectHome={onOpenProjectHome}
        />,
      );
    });
    const card = container.querySelector("[data-ready-card]")!;
    expect(card.textContent).toContain("Ready to start");
    expect(card.textContent).toContain("1 ready");
    expect(card.querySelector("[data-ready-list-mock]")?.textContent).toBe(
      "1 items",
    );
    const home = [...card.querySelectorAll("button")].find(
      (btn) => btn.textContent === "Open project home",
    )!;
    act(() => home.click());
    expect(onOpenProjectHome).toHaveBeenCalledOnce();
    expect(mockedUse).toHaveBeenCalledWith(undefined, "lead-1");
  });
});
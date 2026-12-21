// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { GamesView } from "./GamesView";

vi.mock("../../../app/shell/TitleBar", () => ({ OverlayNav: () => null }));
vi.mock("../../../app/shell/WindowControls", () => ({ WindowControls: () => null }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the fun games on the Play page, not Pattern Rush", async () => {
  await act(async () => root.render(<GamesView onClose={vi.fn()} />));
  const tabs = Array.from(container.querySelectorAll('[role="tablist"][aria-label="Games"] [role="tab"]'));
  expect(tabs.map(tab => tab.textContent)).toEqual(["Blocks", "Runner", "Stack", "Pac-man", "Poker", "Sort", "Solitaire", "Chess"]);
  expect(container.querySelector('[role="region"][aria-label="Play"]')).toBeTruthy();
  expect(container.textContent).not.toContain("Pattern Rush");
});

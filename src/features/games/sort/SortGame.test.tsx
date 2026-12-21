// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { testTable } from "../table/testTable";
import SortGame from "./SortGame";
import { generate, solve } from "./colourSort";

const { panel, show, key, reload, difficulty, measure } = testTable(SortGame);
const tube = (index: number) => panel.querySelector<HTMLButtonElement>(`[data-tube="${index}"]`)!;
const tap = (index: number) => act(() => tube(index).click());

it("pours, pauses the landing, and keeps the move and undo history across switches and reloads", () => {
  const animate = vi.spyOn(Element.prototype, "animate");
  show();
  expect(panel.querySelectorAll("[data-tube]")).toHaveLength(8);
  tap(0);
  tap(6);
  expect(tube(6).querySelector("[data-layer]")).toBeTruthy();
  expect(panel.textContent).toContain("1 pour");
  const landing = animate.mock.results[0].value as Animation;
  show(false);
  expect(landing.playState).toBe("paused");
  expect(key("u")).toBe(false);
  tap(1);
  expect(tube(1).getAttribute("aria-pressed")).toBe("false");
  show();
  expect(landing.playState).toBe("running");
  reload();
  expect(panel.textContent).toContain("1 pour");
  expect(key("u")).toBe(true);
  expect(tube(6).getAttribute("aria-label")).toContain("empty");
  tap(0);
  tap(7);
  key("r");
  expect(panel.textContent).toContain("0 pours");
});

it("advances a solved puzzle and saves levels separately by difficulty", () => {
  show();
  difficulty("low");
  expect(panel.querySelectorAll("[data-tube]")).toHaveLength(6);
  for (const move of solve(generate(7919 + 4 * 104_729, 4))!) {
    tap(move.from);
    tap(move.to);
  }
  expect(panel.textContent).toContain("Sorted in");
  key("n");
  expect(panel.textContent).toContain("Level 2");
  difficulty("hard");
  expect(panel.querySelectorAll("[data-tube]")).toHaveLength(11);
  expect(panel.textContent).toContain("Level 1");
  difficulty("low");
  expect(panel.textContent).toContain("Level 2");
});

it.each([[312, 4], [672, 8]])("balances the tubes across rows with %ipx available", (width, columns) => {
  measure(width, 280);
  show();
  const row = Number.parseFloat(tube(0).parentElement!.style.width);
  const layer = tube(0).querySelector<HTMLElement>("[data-layer]")!;
  expect(row).toBeLessThanOrEqual(width);
  expect(row).toBe((Number.parseFloat(layer.style.width) + 6) * columns + 12 * (columns - 1));
});

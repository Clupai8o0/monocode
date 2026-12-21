// @vitest-environment happy-dom
import { act } from "react";
import { expect, it } from "vitest";
import { freshDecks, makeCard } from "../table/cards";
import { testTable } from "../table/testTable";
import SolitaireGame from "./SolitaireGame";

const { panel, show, key, reload, difficulty, tick, measure } = testTable(SolitaireGame);
const moves = () => panel.querySelector("[data-sol-moves]")?.getAttribute("data-sol-moves");
const waste = () => panel.querySelectorAll('[data-sol="waste"] [role="img"]');

it("draws, undoes after reload, and only changes the draw count on the next deal", () => {
  show();
  expect(panel.querySelectorAll("[data-drop]")).toHaveLength(8);
  act(() => panel.querySelector<HTMLButtonElement>('[data-sol="stock"]')!.click());
  expect(waste()).toHaveLength(1);
  show(false);
  expect(key("d")).toBe(false);
  expect(moves()).toBe("1");
  reload();
  expect(waste()).toHaveLength(1);
  key("u");
  expect(waste()).toHaveLength(0);
  difficulty("hard");
  key(" ");
  expect(waste()).toHaveLength(1);
  key("n");
  key("d");
  expect(waste()).toHaveLength(3);
});

it("pauses the automatic finish while hidden and resumes it when shown", () => {
  const foundations = [0, 1, 2, 3].map(suit =>
    Array.from({ length: 13 }, (_, i) => makeCard(i === 0 ? 14 : i + 1, suit)));
  const king = foundations[0].pop();
  localStorage.setItem("monocode.games.solitaire.state", JSON.stringify({
    tableau: [[], [], [], [], [], [], []], foundations, stock: [], waste: [king], draw: 1, moves: 51,
  }));
  show();
  tick(40);
  show(false);
  tick();
  expect(moves()).toBe("51");
  show();
  tick(50);
  expect(moves()).toBe("52");
  expect(panel.textContent).toContain("All home");
});

it("resumes a newer deal played in the dock while Play was inactive", () => {
  show();
  key("d");
  const first = localStorage.getItem("monocode.games.solitaire.state")!;
  key("d");
  const second = localStorage.getItem("monocode.games.solitaire.state")!;
  localStorage.setItem("monocode.games.solitaire.state", first);
  reload();
  expect(moves()).toBe("1");
  show(false);
  localStorage.setItem("monocode.games.solitaire.state", second);
  show();
  expect(moves()).toBe("2");
  key("u");
  expect(moves()).toBe("1");
});

it.each([[360, 388], [720, 620]])("fits long runs without covering ranks at %ipx", (width, height) => {
  const run = Array.from({ length: 13 }, (_, i) => makeCard(i === 12 ? 14 : 13 - i, i % 2));
  const stock = freshDecks().filter(card => !run.includes(card));
  const pile = [...stock.splice(0, 6).map(card => ({ card, up: false })), ...run.map(card => ({ card, up: true }))];
  localStorage.setItem("monocode.games.solitaire.state", JSON.stringify({
    tableau: [[], [], [], [], [], [], pile], foundations: [[], [], [], []], stock, waste: [], draw: 1, moves: 32,
  }));
  measure(width, height);
  show();
  const column = panel.querySelector<HTMLElement>('[data-drop="6"]')!;
  const cards = [...column.children] as HTMLElement[];
  const cardHeight = Number(cards[0].querySelector("svg")!.getAttribute("height"));
  expect(Number.parseFloat(column.parentElement!.parentElement!.style.width)).toBeLessThanOrEqual(width - 24);
  expect(Number.parseFloat(cards[18].style.top) + 2 * cardHeight + 112).toBeLessThanOrEqual(height);
  expect(Number.parseFloat(cards[7].style.top) - Number.parseFloat(cards[6].style.top)).toBeGreaterThanOrEqual(cardHeight / 3);
});

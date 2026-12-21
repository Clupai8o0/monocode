// @vitest-environment happy-dom
import { act } from "react";
import { expect, it, vi } from "vitest";
import { testTable } from "../table/testTable";
import ChessGame from "./ChessGame";

const { panel, show, reload, difficulty, tick, key, measure } = testTable(ChessGame);
const square = (name: string) => panel.querySelector<HTMLButtonElement>(`[data-square="${name}"]`)!;
function tap(name: string) {
  act(() => {
    square(name).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    square(name).dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
  });
}

class Engine {
  terminate = vi.fn();
  postMessage = vi.fn();
  onmessage?: (event: { data: { result: { move: string; score: number } } }) => void;

  answer() {
    this.onmessage?.({ data: { result: { move: "e7e5", score: 0 } } });
  }
}

it("halts a search while hidden, ignores stale replies and restores a played game", () => {
  const engines: Engine[] = [];
  vi.stubGlobal("Worker", class extends Engine {
    constructor() {
      super();
      engines.push(this);
    }
  });
  show();
  expect(panel.querySelectorAll("[data-square]")).toHaveLength(64);
  difficulty("hard");
  tap("e2");
  expect(square("e4").querySelector("[data-legal-dot]")).toBeTruthy();
  tap("e4");
  expect(square("e4").getAttribute("data-piece")).toBe("1");
  expect(engines[0].postMessage).toHaveBeenCalledWith(expect.objectContaining({
    request: expect.objectContaining({ depth: 4 }),
  }));
  expect(panel.querySelector("[data-table-thinking]")).toBeTruthy();
  show(false);
  expect(engines[0].terminate).toHaveBeenCalled();
  expect(panel.querySelector("[data-table-thinking]")).toBeNull();
  engines[0].answer();
  tick();
  expect(square("e7").getAttribute("data-piece")).toBe("-1");
  expect(key("n")).toBe(false);
  show();
  expect(engines[1].postMessage.mock.calls).toEqual(engines[0].postMessage.mock.calls);
  engines[1].answer();
  tick(350);
  show(false);
  tick();
  expect(square("e7").getAttribute("data-piece")).toBe("-1");
  show();
  expect(engines).toHaveLength(2);
  tick();
  expect(square("e5").getAttribute("data-piece")).toBe("-1");
  reload();
  expect(panel.querySelector("[data-move-list]")?.textContent).toBe("e2e4 e7e5");
  expect(panel.querySelector("select")?.value).toBe("hard");
  act(() => panel.querySelector<HTMLButtonElement>('[data-action="resign"]')!.click());
  expect(panel.textContent).toContain("You resigned");
  key(" ");
  expect(panel.querySelector("[data-chess-board]")?.getAttribute("data-chess-board")).toBe("black");
});

it("runs the local engine when workers are unavailable and pauses its scheduled move", () => {
  vi.stubGlobal("Worker", undefined);
  show();
  difficulty("low");
  tap("d2");
  tap("d4");
  tick(10);
  show(false);
  tick();
  expect(panel.querySelector("[data-move-list]")?.textContent).toBe("d2d4");
  show();
  tick();
  expect(panel.querySelector("[data-move-list]")?.textContent).toMatch(/^d2d4 \w{4}$/);
});

it.each([[340, 240], [488, 604]])("fits the available board area and supports a drag at %ipx", (width, height) => {
  vi.stubGlobal("Worker", Engine);
  measure(width, height);
  show();
  const board = panel.querySelector<HTMLElement>("[data-chess-board]")!;
  const cell = Math.floor(Math.min(width, height) / 8);
  expect(board.style.width).toBe(`${cell * 8}px`);
  expect(board.style.height).toBe(board.style.width);
  vi.spyOn(board, "getBoundingClientRect").mockReturnValue(new DOMRect(70, 60, cell * 8, cell * 8));
  const point = (row: number) => ({ clientX: 70 + 4.5 * cell, clientY: 60 + row * cell, bubbles: true });
  act(() => { square("e2").dispatchEvent(new PointerEvent("pointerdown", point(6.5))); });
  act(() => { window.dispatchEvent(new PointerEvent("pointermove", point(4.5))); });
  act(() => { window.dispatchEvent(new PointerEvent("pointerup", point(4.5))); });
  expect(square("e4").getAttribute("aria-label")).toBe("e4, white pawn");
});

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GridArcade } from "../../terminal/arcade/gridArcade";
import { GRID_GAMES } from "../../terminal/arcade/gridGames";
import { TerminalGridBackground } from "../../terminal/ui/TerminalGridBackground";
import { DOCK_GAMES, GamesArea, GamesDock } from "./GamesDock";

const imported = vi.hoisted(() => vi.fn());
vi.mock("../sort/SortGame", () => {
  imported("sort");
  return { default: ({ active }: { active: boolean }) => <span>Sort is {active ? "active" : "paused"}</span> };
});
vi.mock("../solitaire/SolitaireGame", () => {
  imported("solitaire");
  return { default: () => null };
});
vi.mock("../chess/ChessGame", () => {
  imported("chess");
  return { default: () => null };
});
vi.mock("../arcade/blocksArcade", () => {
  imported("blocks");
  return { createBlocksArcade: () => board };
});
vi.mock("../arcade/runnerArcade", () => {
  imported("runner");
  return { createRunnerArcade: () => board };
});
vi.mock("../arcade/stackArcade", () => {
  imported("stack");
  return { createStackArcade: () => board };
});
vi.mock("../../terminal/arcade/pacmanArcade", () => {
  imported("pacman");
  return { createPacmanArcade: () => board };
});

function makeBoard(): GridArcade
{
  let playing = false;
  return {
    resize: vi.fn(),
    takeControl: vi.fn(() => { playing = true; }),
    releaseControl: vi.fn(() => { playing = false; }),
    steer: vi.fn(), steerEnd: vi.fn(), action: vi.fn(),
    setMode: vi.fn(), mode: () => "mid", controlled: () => playing,
    score: vi.fn(() => 0), lives: () => 3, gameOver: () => false,
    step: vi.fn(), speechBubble: () => null, logoPickup: () => null,
    sprites: () => [], fade: () => 1, stamp: vi.fn(),
  };
}

let board: GridArcade;
let root: Root;
let container: HTMLDivElement;
let frame: FrameRequestCallback;
let resize: () => void;
let resizeTabs: () => void;
let width: number;

beforeEach(() => {
  localStorage.clear();
  board = makeBoard();
  width = 360;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("requestAnimationFrame", vi.fn((next: FrameRequestCallback) => {
    frame = next;
    return 1;
  }));
  vi.stubGlobal("cancelAnimationFrame", vi.fn());
  vi.stubGlobal("ResizeObserver", class {
    constructor(private callback: () => void) {}
    observe(element: Element) {
      if (element.getAttribute("role") === "tablist") {
        resizeTabs = this.callback;
      } else {
        resize = this.callback;
      }
    }
    disconnect() {}
  });
  vi.spyOn(HTMLCanvasElement.prototype, "getBoundingClientRect")
    .mockImplementation(() => new DOMRect(0, 0, width, 560));
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue({
    clearRect: vi.fn(), fillRect: vi.fn(), strokeRect: vi.fn(), drawImage: vi.fn(), setTransform: vi.fn(),
  } as unknown as CanvasRenderingContext2D);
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

function button(label: string)
{
  return Array.from(container.querySelectorAll("button")).find(el =>
    el.textContent?.includes(label) || el.getAttribute("aria-label") === label,
  )!;
}

function key(type: string, value: string, repeat = false)
{
  const event = new KeyboardEvent(type, { key: value, bubbles: true, cancelable: true, repeat });
  act(() => { document.activeElement?.dispatchEvent(event); });
  return event;
}

it("imports no game for the registry or a hidden dock, then only the selected chip", async () => {
  expect(DOCK_GAMES.map(game => game.label)).toEqual(["Blocks", "Runner", "Stack", "Pac-man", "Poker", "Sort", "Solitaire", "Chess"]);
  expect(imported).not.toHaveBeenCalled();
  width = 0;
  await act(async () => root.render(<GamesDock busy={false} onClose={vi.fn()} />));
  expect(imported).not.toHaveBeenCalled();
  width = 360;
  await act(async () => {
    resize();
    await vi.dynamicImportSettled();
  });
  expect(imported.mock.calls).toEqual([["blocks"]]);
  expect(board.takeControl).toHaveBeenCalledOnce();
  await act(async () => button("Runner").click());
  await act(async () => vi.dynamicImportSettled());
  expect(imported.mock.calls).toEqual([["blocks"], ["runner"]]);
  expect(localStorage.getItem("monocode.games.last")).toBe("runner");
  expect(container.querySelectorAll("canvas")).toHaveLength(1);
});

it("routes dock keys only with focus and keeps high scores separate through retries and switches", async () => {
  localStorage.setItem("monocode.games.last", "runner");
  localStorage.setItem("monocode.games.best.runner", "16");
  await act(async () => root.render(<GamesDock busy={false} onClose={vi.fn()} />));
  await act(async () => vi.dynamicImportSettled());
  expect(container.textContent).toContain("Best 16");
  key("keydown", " ");
  key("keydown", " ", true);
  key("keyup", " ");
  expect(board.action).toHaveBeenCalledOnce();
  expect(board.steerEnd).toHaveBeenCalledWith(0, -1);
  key("keydown", "a");
  expect(board.steer).toHaveBeenCalledWith(-1, 0);
  button("Close play panel").focus();
  expect(board.steerEnd).toHaveBeenCalledWith(-1, 0);
  expect(key("keydown", " ").defaultPrevented).toBe(false);
  expect(board.action).toHaveBeenCalledOnce();

  vi.mocked(board.score).mockReturnValue(27);
  act(() => frame(50));
  expect(localStorage.getItem("monocode.games.best.runner")).toBe("27");
  expect(container.textContent).toContain("Score 27");
  vi.mocked(board.score).mockReturnValue(0);
  act(() => frame(100));
  expect(container.textContent).toContain("Best 27");
  await act(async () => button("Stack").click());
  expect(container.textContent).toContain("Best 0");
  expect(localStorage.getItem("monocode.games.best.runner")).toBe("27");
});

it("draws nothing until the current slider board loads and releases held directions", async () => {
  const pending = vi.fn(() => board);
  let finish!: (create: () => GridArcade) => void;
  const blocks = GRID_GAMES.find(game => game.id === "blocks")!;
  vi.spyOn(blocks, "load").mockReturnValue(new Promise(resolve => { finish = resolve; }));
  const other = vi.spyOn(GRID_GAMES.find(game => game.id === "runner")!, "load");
  await act(async () => root.render(<TerminalGridBackground />));
  await act(async () => vi.dynamicImportSettled());
  vi.mocked(requestAnimationFrame).mockClear();
  act(() => button("Blocks").click());
  act(() => button("take control").click());
  expect(requestAnimationFrame).not.toHaveBeenCalled();
  expect(board.stamp).not.toHaveBeenCalled();
  key("keydown", "ArrowRight");
  await act(async () => finish(pending));
  expect(pending).toHaveBeenCalledOnce();
  expect(board.steer).toHaveBeenCalledWith(1, 0);
  key("keyup", "ArrowRight");
  expect(board.steerEnd).toHaveBeenCalledWith(1, 0);
  key("keydown", "W");
  key("keyup", "w");
  expect(board.steerEnd).toHaveBeenCalledWith(0, -1);
  key("keydown", " ");
  expect(board.action).toHaveBeenCalledOnce();
  act(() => frame(50));
  expect(board.stamp).toHaveBeenCalledOnce();
  expect(other).not.toHaveBeenCalled();
  key("keydown", "Escape");
  expect(board.releaseControl).toHaveBeenCalledOnce();
  expect(key("keydown", " ").defaultPrevented).toBe(false);
});

it("resumes from a hidden board without advancing by the time spent away", async () => {
  await act(async () => root.render(<GamesDock busy={false} onClose={vi.fn()} />));
  await act(async () => vi.dynamicImportSettled());
  act(() => frame(100));
  width = 0;
  resize();
  width = 360;
  resize();
  act(() => frame(10_100));
  expect(board.step).toHaveBeenLastCalledWith(33);
});

it("keeps arrow navigation in the chip row until a game is activated", async () => {
  await act(async () => root.render(<GamesDock busy={false} onClose={vi.fn()} />));
  button("Blocks").focus();
  key("keydown", "ArrowRight");
  expect(document.activeElement).toBe(button("Runner"));
  key("keydown", "ArrowRight");
  expect(document.activeElement).toBe(button("Stack"));
  expect(button("Blocks").getAttribute("aria-selected")).toBe("true");
  act(() => button("Stack").click());
  expect(document.activeElement?.getAttribute("role")).toBe("tabpanel");
});

it("reveals and imports only a shown table, keeping previously opened tables paused", async () => {
  localStorage.setItem("monocode.games.last", "sort");
  imported.mockClear();
  await act(async () => root.render(<GamesArea active={false} />));
  await act(async () => vi.dynamicImportSettled());
  expect(imported).not.toHaveBeenCalled();
  const reveal = vi.fn();
  button("Sort").scrollIntoView = reveal;
  await act(async () => root.render(<GamesArea active />));
  await act(async () => vi.dynamicImportSettled());
  expect(reveal).toHaveBeenCalledWith({ block: "nearest", inline: "nearest" });
  reveal.mockClear();
  resizeTabs();
  expect(reveal).toHaveBeenCalledOnce();
  expect(container.textContent).toContain("Sort is active");
  button("Sort").focus();
  key("keydown", "ArrowRight");
  key("keydown", "ArrowRight");
  expect(document.activeElement).toBe(button("Chess"));
  expect(imported.mock.calls).toEqual([["sort"]]);
  key("keydown", "ArrowRight");
  expect(document.activeElement).toBe(button("Blocks"));
  key("keydown", "ArrowLeft");
  await act(async () => button("Chess").click());
  await act(async () => vi.dynamicImportSettled());
  expect(container.textContent).toContain("Sort is paused");
  expect(imported.mock.calls).toEqual([["sort"], ["chess"]]);
  await act(async () => button("Solitaire").click());
  await act(async () => vi.dynamicImportSettled());
  expect(imported.mock.calls).toEqual([["sort"], ["chess"], ["solitaire"]]);
});

// @vitest-environment happy-dom
import { StrictMode, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import PokerGame from "./PokerGame";
import { loadBankroll, loadSession, save } from "./session";

let panel: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0.1);
  localStorage.clear();
  // Two opponents put the user on the button and first to act.
  save("seats", ["claude", "codex"]);
  panel = document.createElement("div");
  panel.setAttribute("role", "tabpanel");
  panel.tabIndex = 0;
  document.body.append(panel);
  root = createRoot(panel);
});

afterEach(() => {
  act(() => root.unmount());
  panel.remove();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function show(active = true)
{
  act(() => root.render(<StrictMode><PokerGame active={active} /></StrictMode>));
}

function button(label: string)
{
  return Array.from(panel.querySelectorAll("button")).find(el =>
    el.textContent?.startsWith(label) || el.getAttribute("aria-label") === label,
  )!;
}

function click(label: string)
{
  act(() => button(label).click());
}

function key(key: string, target: EventTarget = window, init: KeyboardEventInit = {})
{
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  act(() => { target.dispatchEvent(event); });
  return event.defaultPrevented;
}

function tick()
{
  act(() => { vi.advanceTimersByTime(2000); });
}

const status = () => panel.querySelector('[role="status"]')?.textContent;
const cards = () => [...panel.querySelectorAll('[aria-label="Your cards"] svg')].map(el => el.getAttribute("aria-label"));
const phase = () => panel.querySelector("[data-table-phase]")?.getAttribute("data-table-phase");

it("keeps focus at the table when a shortcut removes the raise slider", () => {
  show();
  click("Deal");
  const slider = panel.querySelector("input")!;
  slider.focus();
  expect(key("r", slider)).toBe(true);
  expect(slider.isConnected).toBe(false);
  expect(document.activeElement).toBe(panel.querySelector("[data-table-board]"));
});

it("deals from the shoe, flips cards in place, moves chips both ways and clears them", async () => {
  const animate = vi.spyOn(Element.prototype, "animate");
  const durations = () => animate.mock.calls.map(([, options]) =>
    typeof options === "object" ? options.duration : options);
  const coins = () => panel.querySelectorAll("[data-table-phase] > svg");
  show();
  expect(animate).not.toHaveBeenCalled();
  click("Deal");
  expect(durations()).toContain(220);
  expect(coins()).toHaveLength(4);
  const hidden = panel.querySelector('[data-seat="claude"] [data-card]')!;
  expect(hidden.getAttribute("data-card")).toBe("back");
  click("Fold");
  expect(panel.querySelector('[data-seat="claude"] .table-hop')).toBeTruthy();
  act(() => { vi.advanceTimersByTime(60); });
  expect(status()).toBe("Claude · thinking · 229 tokens");
  let chatted = false;
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    animate.mockClear();
    tick();
    chatted ||= !!panel.querySelector(".table-bubble");
  }
  expect(chatted).toBe(true);
  expect(phase()).toBe("done");
  expect(hidden.isConnected).toBe(true);
  expect(hidden.getAttribute("data-card")).not.toBe("back");
  expect(durations()).toContain(130);
  expect(durations().filter(duration => duration === 260).length).toBeGreaterThanOrEqual(4);
  // happy-dom schedules Web Animations outside Vitest's fake clock.
  for (const coin of coins()) {
    coin.getAnimations().forEach(animation => animation.finish());
  }
  await Promise.resolve();
  expect(coins()).toHaveLength(0);
  expect(panel.querySelector(".poker-recap")?.textContent).toContain("you fold");
  click("Next hand");
  expect(panel.querySelector(".poker-recap")).toBeNull();
});

it("still deals and reveals hands with reduced motion and no web animations", () => {
  vi.spyOn(window, "matchMedia").mockReturnValue({ matches: true } as MediaQueryList);
  const animate = vi.spyOn(Element.prototype, "animate");
  show();
  click("Deal");
  click("Fold");
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(phase()).toBe("done");
  expect(panel.querySelectorAll('[data-seat] [data-card="back"]')).toHaveLength(0);
  expect(animate).not.toHaveBeenCalled();
});

it("deals, folds, pauses the pending AI turn, then reveals every hand until the next deal", () => {
  show();
  click("Deal");
  const dealt = cards();
  expect(dealt).toHaveLength(2);
  expect(new Set(dealt).size).toBe(2);
  expect(panel.querySelectorAll('[aria-label="Face-down card"]')).toHaveLength(4);
  expect(status()).toBe("Your turn");
  click("Fold");
  expect(panel.querySelector('[data-seat="you"]')?.textContent).toContain("Folded");
  expect(status()).toBe("Claude · thinking · 180 tokens");

  act(() => { vi.advanceTimersByTime(10); });
  show(false);
  tick();
  expect(status()).toBe("Paused");
  expect(phase()).toBe("preflop");
  expect(cards()).toEqual(dealt);
  expect(key("a")).toBe(false);
  show();
  expect(status()).toBe("Claude · thinking · 180 tokens");
  expect(cards()).toEqual(dealt);
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(phase()).toBe("done");
  expect(panel.querySelectorAll('[aria-label="Face-down card"]')).toHaveLength(0);
  expect(panel.querySelectorAll('[data-seat] svg[data-card]')).toHaveLength(6);
  tick();
  expect(cards()).toEqual(dealt);
  click("Next hand");
  expect(phase()).toBe("preflop");
  expect(cards()).not.toEqual(dealt);
  expect(loadBankroll().tokens).toBe(9950);
});

it("respects the dock's focus and ignores repeats, modifiers, inactive controls and other panes", () => {
  show();
  panel.focus();
  expect(key(" ", panel)).toBe(true);
  expect(key("f", panel, { repeat: true })).toBe(true);
  expect(key("f", panel, { metaKey: true })).toBe(false);
  expect(key("f", document.body)).toBe(false);
  expect(status()).toBe("Your turn");
  show(false);
  expect(key("f", panel)).toBe(false);
  click("Fold");
  show();
  expect(status()).toBe("Your turn");
  expect(key("F")).toBe(true);
  expect(status()).toBe("Claude · thinking · 180 tokens");
});

it.each([
  ["c", 50],
  ["r", 100],
  ["a", 5000],
] as const)("plays %s and records exactly one wager", (shortcut, paid) => {
  show();
  click("Deal");
  expect(key(shortcut)).toBe(true);
  expect(loadBankroll().tokens).toBe(10000 - paid);
  expect(button("Fold").disabled).toBe(true);
  expect(status()).toBe("Claude · thinking · 180 tokens");
});

it("resumes an all-in hand after unmount and settles it just once", () => {
  save("bankroll", { tokens: 50, peak: 10000, rivals: {} });
  show();
  click("Deal");
  const dealt = cards();
  click("All in");
  expect(loadBankroll().tokens).toBe(0);
  act(() => root.render(null));
  vi.mocked(Math.random).mockReturnValue(0.7);
  show();
  expect(cards()).toEqual(dealt);
  expect(status()).toBe("Claude · thinking · 180 tokens");
  expect(panel.querySelector('[data-seat="you"]')?.textContent).toContain("All in");
  expect(loadBankroll().tokens).toBe(0);
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(phase()).toBe("done");
  expect(panel.querySelector(".poker-recap")?.textContent).toContain("blinds Claude 25, Codex 50, you call 50 (all in)");
  const settled = loadBankroll();
  expect(localStorage.getItem("monocode.games.poker.recovery")).toBeNull();
  expect(Object.values(settled.rivals).reduce((a, b) => a + b, 0)).toBe(settled.tokens - 50);
  act(() => root.render(null));
  show();
  expect(phase()).toBe("idle");
  expect(loadBankroll()).toEqual(settled);
});

it("keeps the flop and the remaining deck across a second mount", () => {
  save("bankroll", { tokens: 50, peak: 10000, rivals: {} });
  show();
  click("Deal");
  click("All in");
  tick();
  tick();
  tick();
  expect(phase()).toBe("flop");
  const flop = loadSession().table!.hand;
  expect(flop.board).toHaveLength(3);
  act(() => root.render(null));
  show();
  expect(phase()).toBe("flop");
  expect(loadSession().table!.hand).toEqual(flop);
  for (let i = 0; i < 100 && phase() === "flop"; i++) {
    tick();
  }
  expect(phase()).toBe("turn");
  expect(loadSession().table!.hand.board).toEqual([...flop.board, flop.deck[flop.deck.length - 2]]);
  expect(loadBankroll().tokens).toBe(0);
});

it("resumes a hand saved before action logs were introduced", () => {
  show();
  click("Deal");
  const dealt = cards();
  act(() => root.render(null));
  const slot = "monocode.games.poker.bankroll";
  const saved = JSON.parse(localStorage.getItem(slot)!);
  delete saved.table.log;
  localStorage.setItem(slot, JSON.stringify(saved));
  show();
  expect(cards()).toEqual(dealt);
  click("Fold");
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(panel.querySelector(".poker-recap")?.textContent).toContain("you fold");
});

it.each([
  "missing hand", "all folded", "missing balance and deck", "missing peak and hand", "unreadable JSON",
])("refunds only the committed chips once for a damaged save (%s)", damage => {
  save("bankroll", { tokens: 7200, peak: 11000, rivals: { claude: -100 } });
  show();
  click("Deal");
  click("Raise");
  expect(loadBankroll().tokens).toBe(7100);
  act(() => root.render(null));
  const key = "monocode.games.poker.bankroll";
  const saved = JSON.parse(localStorage.getItem(key)!);
  if (damage === "missing hand") {
    saved.table.hand = null;
    localStorage.removeItem("monocode.games.poker.recovery");
  } else if (damage === "missing peak and hand") {
    delete saved.peak;
    delete saved.table.hand;
  } else if (damage === "all folded") {
    for (const seat of saved.table.hand.seats) {
      seat.folded = true;
    }
    saved.table.hand.toAct = -1;
  } else if (damage === "missing balance and deck") {
    delete saved.beforeHand;
    delete saved.table.hand.deck;
  }
  localStorage.setItem(key, damage === "unreadable JSON" ? "{" : JSON.stringify(saved));
  show();
  expect(phase()).toBe("idle");
  expect(loadBankroll()).toEqual({ tokens: 7200, peak: 11000, rivals: { claude: -100 } });
  expect(localStorage.getItem("monocode.games.poker.recovery")).toBeNull();
  act(() => root.render(null));
  show();
  expect(loadBankroll().tokens).toBe(7200);
});

it("keeps the match when the dock opens between hands on Play", () => {
  show();
  click("Deal");
  click("Fold");
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(button("Next hand")).toBeTruthy();
  show(false);
  const dockRoot = createRoot(document.createElement("div"));
  act(() => dockRoot.render(<PokerGame active />));
  act(() => dockRoot.unmount());
  show();
  expect(button("Next hand")).toBeTruthy();
  click("Next hand");
  expect(panel.textContent).toContain("Hand 2");
  expect(loadBankroll().tokens).toBe(9950);
});

it("resumes the dock's latest wager when the paused Play page becomes active again", () => {
  show();
  click("Deal");
  show(false);
  const dock = document.createElement("div");
  const dockRoot = createRoot(dock);
  act(() => dockRoot.render(<PokerGame active />));
  try {
    const allIn = dock.querySelector<HTMLButtonElement>('[aria-keyshortcuts="A"]');
    expect(allIn).toBeTruthy();
    act(() => allIn!.click());
  } finally {
    act(() => dockRoot.unmount());
  }
  show();
  expect(status()).toBe("Claude · thinking · 180 tokens");
  expect(loadBankroll().tokens).toBe(5000);
});

it("sizes bets with the pot presets and locks the chosen difficulty until the game ends", () => {
  show();
  const difficulty = panel.querySelector("select")!;
  act(() => {
    difficulty.value = "hard";
    difficulty.dispatchEvent(new Event("change", { bubbles: true }));
  });
  click("Deal");
  expect(difficulty.disabled).toBe(true);
  expect(button("Call 200")).toBeTruthy();
  click("½ pot");
  expect(panel.querySelector("input")?.value).toBe("450");
  click("Pot");
  expect(panel.querySelector("input")?.value).toBe("700");
  click("Raise");
  expect(loadBankroll().tokens).toBe(9300);
  act(() => root.render(null));
  show();
  expect(panel.querySelector("select")?.value).toBe("hard");
  expect(panel.textContent).toContain("Blinds 100/200");
});

it("settles once, persists the bankroll and opponent records, and offers another game", () => {
  save("bankroll", { tokens: 50, peak: 10000, rivals: {} });
  show();
  click("Deal");
  click("All in");
  expect(loadBankroll().tokens).toBe(0);
  // Both blinds respond, then the dealer must wait to deal the flop.
  tick();
  tick();
  expect(phase()).toBe("preflop");
  expect(status()).toBe("Dealing…");
  show(false);
  tick();
  expect(phase()).toBe("preflop");
  show();
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  expect(phase()).toBe("done");
  const saved = loadBankroll();
  expect(Object.keys(saved.rivals).length).toBeGreaterThan(0);
  expect(Object.values(saved.rivals).reduce((a, b) => a + b, 0)).toBe(saved.tokens - 50);
  show(false);
  show();
  expect(loadBankroll()).toEqual(saved);
  if (saved.tokens === 0) {
    click("Refill");
    expect(loadBankroll().tokens).toBe(5000);
    click("Change seats");
  } else {
    click("Leave table");
  }
  expect(phase()).toBe("idle");
  act(() => root.render(null));
  show();
  expect(button("Claude").getAttribute("aria-pressed")).toBe("true");
  expect(loadBankroll().rivals).toEqual(saved.rivals);
  expect(button("Deal")).toBeTruthy();
});

it("keeps playing in memory when storage is unavailable", () => {
  vi.stubGlobal("localStorage", {
    getItem() { throw new Error("disabled"); },
    setItem() { throw new Error("disabled"); },
  });
  show();
  click("Deal");
  expect(cards()).toHaveLength(2);
  expect(panel.querySelectorAll('[aria-label="Face-down card"]')).toHaveLength(8);
});

it("keeps an intentionally empty selection and fills the same two seats on remount", () => {
  show();
  click("Claude");
  click("Codex");
  act(() => root.render(null));
  show();
  expect(panel.querySelectorAll('[aria-pressed="true"]')).toHaveLength(0);
  click("Deal");
  expect([...panel.querySelectorAll("[data-seat]")].map(el => el.getAttribute("data-seat")))
    .toEqual(["kimi", "claude", "you"]);
});

it("retains keyboard control when leaving a hand and returning to the picker", () => {
  show();
  click("Deal");
  click("Fold");
  for (let i = 0; i < 100 && phase() !== "done"; i++) {
    tick();
  }
  button("Leave table").focus();
  click("Leave table");
  expect(phase()).toBe("idle");
  expect(key(" ")).toBe(true);
  expect(phase()).toBe("preflop");
});

it("seats up to five agents and keeps a full table stopped when hidden", () => {
  show();
  click("Gemini");
  click("DeepSeek");
  click("Grok");
  expect(button("Kimi").disabled).toBe(true);
  click("Deal");
  expect(panel.querySelectorAll('[aria-label="Face-down card"]')).toHaveLength(10);
  expect(status()).toBe("Gemini · thinking · 180 tokens");
  show(false);
  tick();
  tick();
  show();
  expect(status()).toBe("Gemini · thinking · 180 tokens");
  tick();
  expect(status()).toBe("DeepSeek · thinking · 180 tokens");
});

it("loads only valid poker records and leaves other games' keys alone", () => {
  localStorage.setItem("monocode.games.best.blocks", "120");
  localStorage.setItem("monocode.games.poker.bankroll", JSON.stringify({
    tokens: 18000, peak: 14000, rivals: { codex: 1500, claude: "broken", unknown: 900 },
  }));
  localStorage.setItem("monocode.games.poker.seats", '["claude","codex","codex","unknown"]');
  show();
  expect(button("Codex").title).toBe("you're up 1.5k on Codex");
  expect(panel.querySelectorAll('[aria-pressed="true"]')).toHaveLength(2);
  expect(loadBankroll()).toEqual({ tokens: 18000, peak: 18000, rivals: { codex: 1500 } });
  click("Deal");
  click("Call");
  expect(loadBankroll()).toEqual({ tokens: 17950, peak: 18000, rivals: { codex: 1500 } });
  expect(localStorage.getItem("monocode.games.best.blocks")).toBe("120");
  expect(Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)).sort()).toEqual([
    "monocode.games.best.blocks",
    "monocode.games.poker.bankroll",
    "monocode.games.poker.recovery",
    "monocode.games.poker.seats",
  ]);
});

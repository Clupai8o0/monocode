// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrCard } from "../data/prWatchApi";
import { getSnapshot, publishPrCards } from "../model/prCards";
import { usePrCards } from "./usePrCards";

const api = vi.hoisted(() => ({
  prWatchCards: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("../data/prWatchApi", () => ({
  prWatchCards: api.prWatchCards,
}));

vi.mock("@tauri-apps/api/event", () => ({
  listen: api.listen,
}));

const card: PrCard = {
  sessionId: "s1",
  repo: "acme/widgets",
  number: 12,
  title: "Fix the card",
  url: "https://github.com/acme/widgets/pull/12",
  state: "open",
  passed: 1,
  failed: 0,
  pending: 0,
  watching: false,
  wakes: 0,
  polledAt: null,
};

let root: Root;
let handlers: Array<() => void>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  publishPrCards([]);
  handlers = [];
  api.prWatchCards.mockReset();
  api.listen.mockReset();
  api.listen.mockImplementation(async (name: string, handler: () => void) => {
    expect(name).toBe("pr-watch-updated");
    handlers.push(handler);
    return () => {
      handlers = handlers.filter((item) => item !== handler);
    };
  });
  document.body.replaceChildren();
  root = createRoot(document.body.appendChild(document.createElement("div")));
});

afterEach(() => {
  act(() => {
    root.unmount();
  });
  publishPrCards([]);
});

function Probe() {
  usePrCards();
  return null;
}

it("reads the cards on mount and again when the watch event fires", async () => {
  api.prWatchCards.mockResolvedValue([card]);
  await act(async () => {
    root.render(createElement(Probe));
  });
  expect(getSnapshot()).toEqual([card]);

  api.prWatchCards.mockResolvedValue([{ ...card, title: "Next" }]);
  await act(async () => {
    for (const handler of handlers) {
      handler();
    }
    await Promise.resolve();
  });
  expect(getSnapshot()[0]?.title).toBe("Next");
});

it("keeps the old cards when a read fails", async () => {
  api.prWatchCards.mockResolvedValue([card]);
  await act(async () => {
    root.render(createElement(Probe));
  });
  api.prWatchCards.mockRejectedValue("offline");
  await act(async () => {
    for (const handler of handlers) {
      handler();
    }
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(getSnapshot()).toEqual([card]);
});

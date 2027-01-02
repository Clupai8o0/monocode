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

it("keeps the newer answer when an older read lands last", async () => {
  const answers: Array<(cards: PrCard[]) => void> = [];
  api.prWatchCards.mockImplementation(
    () =>
      new Promise<PrCard[]>((resolve) => {
        answers.push(resolve);
      }),
  );
  await act(async () => {
    root.render(createElement(Probe));
  });
  await act(async () => {
    for (const handler of handlers) {
      handler();
    }
  });
  const last = answers.length - 1;
  expect(last).toBeGreaterThan(0);
  await act(async () => {
    answers[last]!([{ ...card, title: "Newest" }]);
    await Promise.resolve();
  });
  await act(async () => {
    for (let index = 0; index < last; index += 1) {
      answers[index]!([{ ...card, title: "Stale" }]);
    }
    await Promise.resolve();
  });
  expect(getSnapshot()[0]?.title).toBe("Newest");
});

it("reads again once it is listening, for a change sent before that", async () => {
  let ready: (stop: () => void) => void = () => {};
  api.listen.mockImplementation(
    () =>
      new Promise<() => void>((resolve) => {
        ready = resolve;
      }),
  );
  api.prWatchCards.mockResolvedValue([card]);
  await act(async () => {
    root.render(createElement(Probe));
  });
  expect(api.prWatchCards).toHaveBeenCalledTimes(1);
  api.prWatchCards.mockResolvedValue([{ ...card, title: "Changed meanwhile" }]);
  await act(async () => {
    ready(() => undefined);
    await Promise.resolve();
    await Promise.resolve();
  });
  expect(api.prWatchCards).toHaveBeenCalledTimes(2);
  expect(getSnapshot()[0]?.title).toBe("Changed meanwhile");
});

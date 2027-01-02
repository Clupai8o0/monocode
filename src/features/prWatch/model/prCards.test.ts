import { beforeEach, expect, it, vi } from "vitest";
import type { PrCard } from "../data/prWatchApi";
import {
  getSnapshot,
  prCardOf,
  publishPrCards,
  savePrCards,
  startPrCardsRead,
  subscribe,
} from "./prCards";

function row(title: string, failed = 0): PrCard {
  return {
    sessionId: "s1",
    repo: "acme/widgets",
    number: 12,
    title,
    url: "https://github.com/acme/widgets/pull/12",
    state: "open",
    passed: 1,
    failed,
    pending: 0,
    watching: false,
    wakes: 0,
    polledAt: null,
  };
}

beforeEach(() => {
  publishPrCards([]);
});

it("notifies once when a row changes and stays quiet for an equal list", () => {
  const heard = vi.fn();
  const stop = subscribe(heard);
  try {
    publishPrCards([row("One")]);
    publishPrCards([row("One")]);
    publishPrCards([row("Two", 1)]);
    expect(heard).toHaveBeenCalledTimes(2);
    expect(prCardOf("s1")).toEqual(row("Two", 1));
    expect(getSnapshot()).toHaveLength(1);
    expect(prCardOf("missing")).toBeUndefined();
  } finally {
    stop();
  }
});

it("drops a read's answer only when a newer answer or a save has landed", () => {
  const older = startPrCardsRead();
  const newer = startPrCardsRead();
  newer([row("Newer")]);
  older([row("Older")]);
  expect(prCardOf("s1")?.title).toBe("Newer");

  // A newer read that never answers does not throw the older answer away.
  const good = startPrCardsRead();
  startPrCardsRead();
  good([row("Good")]);
  expect(prCardOf("s1")?.title).toBe("Good");

  const before = startPrCardsRead();
  savePrCards((cards) => cards.map((card) => ({ ...card, watching: true })));
  before([row("Before the save")]);
  expect(prCardOf("s1")?.title).toBe("Good");
  expect(prCardOf("s1")?.watching).toBe(true);

  startPrCardsRead()([row("After")]);
  expect(prCardOf("s1")?.title).toBe("After");
});

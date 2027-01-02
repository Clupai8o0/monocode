import { beforeEach, expect, it, vi } from "vitest";
import type { PrCard } from "../data/prWatchApi";
import {
  clearPrCardNotes,
  getSnapshot,
  prCardOf,
  publishPolledPrCards,
  publishPrCards,
  savePrCards,
  setPrCardNote,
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

it("keeps each note after a good poll for as long as its kind says", () => {
  clearPrCardNotes();
  const rows = [
    row("One"),
    { ...row("Two"), sessionId: "s2" },
    { ...row("Three"), sessionId: "s3" },
  ];
  publishPrCards(rows);
  setPrCardNote("s1", "until the next poll");
  setPrCardNote("s2", "the send was refused", "wake");
  setPrCardNote("s3", "the folder was removed", "watch");

  publishPolledPrCards(rows, new Set(["s2"]));
  expect(prCardOf("s1")?.note).toBeUndefined();
  expect(prCardOf("s2")?.note).toBe("the send was refused");
  expect(prCardOf("s3")?.note).toBe("the folder was removed");

  // The wake was sent or dropped: its note goes. The removed folder's stays.
  publishPolledPrCards(rows, new Set());
  expect(prCardOf("s2")?.note).toBeUndefined();
  expect(prCardOf("s3")?.note).toBe("the folder was removed");

  // Watched again: the note goes, and does not come back.
  const watched = rows.map((card) => (card.sessionId === "s3" ? { ...card, watching: true } : card));
  publishPolledPrCards(watched, new Set());
  expect(prCardOf("s3")?.note).toBeUndefined();
  publishPolledPrCards(rows, new Set());
  expect(prCardOf("s3")?.note).toBeUndefined();

  // A card that is gone takes its note with it.
  setPrCardNote("s3", "the folder was removed", "watch");
  publishPolledPrCards(rows.slice(0, 2), new Set());
  publishPolledPrCards(rows, new Set());
  expect(prCardOf("s3")?.note).toBeUndefined();
});

it("drops a removed folder's note when the chat links another pull request or this one is no longer open", () => {
  clearPrCardNotes();
  publishPrCards([row("One")]);
  setPrCardNote("s1", "the folder was removed", "watch");
  publishPolledPrCards([{ ...row("Other"), number: 13 }], new Set());
  expect(prCardOf("s1")?.note).toBeUndefined();

  publishPrCards([row("One")]);
  setPrCardNote("s1", "the folder was removed", "watch");
  publishPolledPrCards([{ ...row("One"), state: "merged" }], new Set());
  expect(prCardOf("s1")?.note).toBeUndefined();
});

import { beforeEach, expect, it, vi } from "vitest";
import type { PrCard } from "../data/prWatchApi";
import { getSnapshot, prCardOf, publishPrCards, subscribe } from "./prCards";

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

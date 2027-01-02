import { expect, it, vi } from "vitest";
import type { PrEvent } from "../data/prWatchApi";
import { offerPrSettle, subscribePrSettle } from "./prSettleQueue";

const event = { sessionId: "s1", kind: "merged" } as PrEvent;

it("hands an event to every listener until it unsubscribes, and drops it with none", () => {
  offerPrSettle(event);
  const first = vi.fn();
  const second = vi.fn();
  const stopFirst = subscribePrSettle(first);
  const stopSecond = subscribePrSettle(second);
  expect(first).not.toHaveBeenCalled();
  offerPrSettle(event);
  stopFirst();
  offerPrSettle(event);
  stopSecond();
  offerPrSettle(event);
  expect(first).toHaveBeenCalledExactlyOnceWith(event);
  expect(second).toHaveBeenCalledTimes(2);
});

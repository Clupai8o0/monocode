import { expect, it } from "vitest";
import { publishShownChats, shownNow } from "./shownChats";

it("knows the chats in the panes on screen", () => {
  const clear = publishShownChats(["a", "b"]);
  expect(shownNow("a")).toBe(true);
  expect(shownNow("b")).toBe(true);
  expect(shownNow("c")).toBe(false);
  clear();
  expect(shownNow("a")).toBe(false);
});

it("keeps a newer tab's chats when the older tab clears late", () => {
  const clearOld = publishShownChats(["a"]);
  publishShownChats(["b"]);
  clearOld();
  expect(shownNow("a")).toBe(false);
  expect(shownNow("b")).toBe(true);
});

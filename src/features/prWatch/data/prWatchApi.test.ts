import { invoke } from "@tauri-apps/api/core";
import { expect, it, vi } from "vitest";
import { prWatchCards, prWatchClear, prWatchSet } from "./prWatchApi";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

it("calls the pull request watch commands", async () => {
  await prWatchCards();
  expect(invoke).toHaveBeenCalledWith("pr_watch_cards");
  await prWatchSet("s1");
  expect(invoke).toHaveBeenLastCalledWith("pr_watch_set", {
    sessionId: "s1",
    by: "person",
  });
  await prWatchClear("s1");
  expect(invoke).toHaveBeenLastCalledWith("pr_watch_clear", { sessionId: "s1" });
});

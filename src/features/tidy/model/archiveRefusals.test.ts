import { expect, it } from "vitest";
import {
  archiveSelected,
  expectArchiveRefusal,
  noteArchiveRefusal,
  takeArchiveRefusal,
} from "./archiveRefusals";

it("keeps going after one chat needs a decision", async () => {
  const tried: string[] = [];
  const result = await archiveSelected(["a", "b", "c", "d", "e"], async (id) => {
    tried.push(id);
    if (id === "b") {
      noteArchiveRefusal(id, "Needs your answer: unmerged work on mc/x");
      return false;
    }
    return true;
  });
  expect(tried).toEqual(["a", "b", "c", "d", "e"]);
  expect(result).toEqual({
    archived: ["a", "c", "d", "e"], kept: 1,
    reasons: { b: "Needs your answer: unmerged work on mc/x" },
  });
  expect(takeArchiveRefusal("b")).toBeUndefined();
});

it("does not skip later rows when a save throws", async () => {
  expect(await archiveSelected(["a", "b"], async (id) => {
    if (id === "a") throw new Error("save failed");
    return true;
  })).toEqual({ archived: ["b"], kept: 1, reasons: { a: "save failed" } });
});

it("hands a refusal reason over once", () => {
  expectArchiveRefusal("a");
  noteArchiveRefusal("a", "Merge back did not run: busy.");
  expect(takeArchiveRefusal("a")).toBe("Merge back did not run: busy.");
  expect(takeArchiveRefusal("a")).toBeUndefined();
});

it("keeps nothing for a session nobody is waiting on", () => {
  noteArchiveRefusal("b", "Cancelled at the merge question.");
  expectArchiveRefusal("b");
  expect(takeArchiveRefusal("b")).toBeUndefined();
});

it("stops listening once taken", () => {
  expectArchiveRefusal("c");
  takeArchiveRefusal("c");
  noteArchiveRefusal("c", "late");
  expectArchiveRefusal("c");
  expect(takeArchiveRefusal("c")).toBeUndefined();
});

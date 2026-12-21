import { expect, it } from "vitest";
import {
  expectArchiveRefusal,
  noteArchiveRefusal,
  takeArchiveRefusal,
} from "./archiveRefusals";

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

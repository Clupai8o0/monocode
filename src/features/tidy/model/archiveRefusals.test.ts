import { expect, it } from "vitest";
import {
  clearArchiveRefusal,
  noteArchiveRefusal,
  takeArchiveRefusal,
} from "./archiveRefusals";

it("hands a refusal reason over once", () => {
  noteArchiveRefusal("a", "Merge back did not run: busy.");
  expect(takeArchiveRefusal("a")).toBe("Merge back did not run: busy.");
  expect(takeArchiveRefusal("a")).toBeUndefined();
});

it("clears an old reason before a new try", () => {
  noteArchiveRefusal("b", "old");
  clearArchiveRefusal("b");
  expect(takeArchiveRefusal("b")).toBeUndefined();
});

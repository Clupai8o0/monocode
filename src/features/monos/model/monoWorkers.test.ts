// @vitest-environment happy-dom
import { expect, it } from "vitest";

it("remembers a Mono's workers across loaded pages", async () => {
  const { rememberMonoWorkers } = await import("./monoContributions");
  localStorage.clear();
  rememberMonoWorkers("m1", ["a", "b"]);
  expect(rememberMonoWorkers("m1", ["c"])).toEqual(["a", "b", "c"]);
  expect(rememberMonoWorkers("m2", [])).toEqual([]);
});

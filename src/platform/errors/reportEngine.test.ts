// @vitest-environment node
import { afterEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { report } from "./report";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("writes errors to the engine's own log, where there is no window", async () => {
  vi.useFakeTimers();
  const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
  report(new Error("child failed"), "harness:child");
  report("plain words", "harness:other");
  await vi.advanceTimersByTimeAsync(1000);
  expect(invoke).not.toHaveBeenCalled();
  const lines = log.mock.calls.map(([line]) => line).filter((line) => typeof line === "string");
  expect(lines).toEqual([
    "[monocode] harness:child: child failed",
    "[monocode] harness:other: plain words",
  ]);
});

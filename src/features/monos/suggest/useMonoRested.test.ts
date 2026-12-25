// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { Block } from "../../sessions/model/session";
import { useMonoRested } from "./useMonoRested";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("offers suggestions as soon as an open chat has rested", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const blocks: Block[] = [
    { id: "u", role: "user", text: "hi", startedAt: Date.now() },
  ];
  const container = document.createElement("div");
  const root = createRoot(container);
  const Probe = () => String(useMonoRested(blocks));
  act(() => root.render(createElement(Probe)));
  expect(container.textContent).toBe("false");
  act(() => vi.advanceTimersByTime(29 * 60_000));
  expect(container.textContent).toBe("false");
  act(() => vi.advanceTimersByTime(60_000));
  expect(container.textContent).toBe("true");
  act(() => root.unmount());
});

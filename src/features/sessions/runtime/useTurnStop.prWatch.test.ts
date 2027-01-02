// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { useTurnStop } from "./useTurnStop";

const endPrWatch = vi.hoisted(() => vi.fn(async () => undefined));

vi.mock("../../prWatch/hooks/usePrWatch", () => ({ endPrWatch }));

it("ends the watch for the person's Stop only", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  let stops!: ReturnType<typeof useTurnStop>;
  const cancelLocalTurn = vi.fn(async () => [] as void[]);
  function Probe() {
    stops = useTurnStop({
      sessionsRef: { current: [] },
      movingChats: { current: new Set() },
      moveHolds: { current: new Set() },
      stoppingToMove: { current: false },
      noteEffortStop: () => {},
      cancelLocalTurn,
      onStopRef: { current: null },
    });
    return null;
  }
  const root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(Probe));
  });
  void stops.stopTurn("s1");
  void stops.onStop("s2", true);
  expect(endPrWatch).not.toHaveBeenCalled();
  void stops.onStop("s3");
  expect(endPrWatch).toHaveBeenCalledExactlyOnceWith("s3");
  expect(cancelLocalTurn).toHaveBeenCalledTimes(3);
  act(() => root.unmount());
});

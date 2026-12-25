// @vitest-environment happy-dom
import { beforeEach, expect, it } from "vitest";
import {
  clearGuardLowered,
  guardLowered,
  habitRunMode,
  markGuardLowered,
} from "./guardLowered";
import { clearSteering, markSteering, steeringMessage } from "./steeringMark";

beforeEach(() => localStorage.clear());

it("remembers a chat moved off a provider with the check until it moves back", () => {
  expect(guardLowered("chat")).toBe(false);
  markGuardLowered("chat");
  markGuardLowered("chat");
  expect(guardLowered("chat")).toBe(true);
  expect(guardLowered("other")).toBe(false);
  clearGuardLowered("chat");
  expect(guardLowered("chat")).toBe(false);
});

it("runs a moved Mono's habits on Auto, and leaves every other habit alone", () => {
  // Never moved: a habit on any provider keeps the mode it was given.
  expect(habitRunMode(undefined, "cursor", "mono:m")).toBe("full-access");
  expect(habitRunMode("supervised", "cursor", "mono:m")).toBe("supervised");
  markGuardLowered("mono:m");
  expect(habitRunMode(undefined, "cursor", "mono:m")).toBe("auto");
  expect(habitRunMode("full-access", "cursor", "mono:m")).toBe("auto");
  expect(habitRunMode("supervised", "cursor", "mono:m")).toBe("supervised");
  // Back on a provider with the check, full access is full access again.
  expect(habitRunMode(undefined, "claude", "mono:m")).toBe("full-access");
});

it("marks the one follow-up being handed to the agent", () => {
  expect(steeringMessage("chat")).toBeUndefined();
  markSteering("chat", "q1");
  markSteering("other", "q2");
  expect(steeringMessage("chat")).toBe("q1");
  clearSteering("chat");
  expect(steeringMessage("chat")).toBeUndefined();
  expect(steeringMessage("other")).toBe("q2");
  localStorage.setItem("monocode.queue.steering.v1", "not json");
  expect(steeringMessage("other")).toBeUndefined();
});

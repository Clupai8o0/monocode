import { describe, expect, it } from "vitest";
import vectors from "../../../../tests/fixtures/routing-vectors.json";
import {
  DEFAULT_ROUTING, harnessState, meterState, parseRoutingSettings, planUnits,
  rankForRole, resetText, stateWord, type MeterReading,
} from "./routingPolicy";
import type { ModelRoleEntry } from "./modelRoles";

describe("meterState", () => {
  it.each(vectors)("$name", ({ now, settings, reading, protectedKeep, expect: expected }) => {
    const state = meterState(reading, protectedKeep ?? undefined, parseRoutingSettings(settings), now);
    expect(state.burn).toBe(expected.burn);
    expect(state.reserve).toBe(expected.reserve);
    expect(state.unknown).toBe(expected.unknown);
    expect(Math.abs(state.pace - expected.pace)).toBeLessThanOrEqual(0.001);
    if (expected.left == null) expect(state.left).toBeNull();
    else expect(Math.abs(state.left! - expected.left)).toBeLessThanOrEqual(0.001);
    if (expected.burn) expect(state.burnUntil).toBe(expected.burnUntil);
  });
});

it("defaults bad fields, clamps numbers and accepts an empty reserve", () => {
  expect(parseRoutingSettings(null)).toEqual(DEFAULT_ROUTING);
  expect(parseRoutingSettings({ burn: [], pace: "no", reserve: 2 })).toEqual(DEFAULT_ROUTING);
  expect(parseRoutingSettings({ reserve: {} }).reserve).toEqual({});
  expect(parseRoutingSettings({ burn: { hours: 1.5 } }).burn.hours).toBe(1.5);
  expect(parseRoutingSettings({
    burn: { enabled: false, hours: -2, minLeft: 101 }, pace: false,
    reserve: { bad: { keep: 5 }, cursor: { keep: "oops" }, codex: { keep: 42.7 } },
  })).toEqual({
    burn: { enabled: false, hours: 1, minLeft: 100 }, pace: false,
    reserve: { cursor: { keep: 50 }, codex: { keep: 43 } },
  });
  expect(parseRoutingSettings({ burn: { hours: 500, minLeft: -1 } }).burn)
    .toEqual({ enabled: true, hours: 336, minLeft: 0 });
});

const now = 1_800_000_000_000;
const hour = 3_600_000;
const reading: MeterReading = {
  id: "default", usedPercent: 57, headroom: 43, resetsAt: now + 14 * hour,
  windowMinutes: 10_080, updatedAt: now,
};
const claude: ModelRoleEntry = { harness: "claude", model: "a", weight: 10 };
const codex: ModelRoleEntry = { harness: "codex", model: "b", weight: 80 };
const cursor: ModelRoleEntry = { harness: "cursor", model: "c", weight: 100 };

it("uses the earliest usable burn, the highest pace and only reports unknown if all are", () => {
  const state = harnessState([
    { ...reading, blocked: true, resetsAt: now + hour },
    { ...reading, headroom: 0, resetsAt: now + 2 * hour },
    { ...reading, resetsAt: now + 18 * hour, plan: "Pro" },
    { ...reading, usedPercent: 90, plan: "Ultra" },
    { ...reading, usedPercent: null },
  ], undefined, DEFAULT_ROUTING, now);
  expect(state).toMatchObject({
    burn: true, burnUntil: reading.resetsAt, left: 10, plan: "Ultra", pace: 2, unknown: false,
  });
  expect(resetText(state.burnUntil!, now)).toBe("resets in 14h");
  expect(stateWord(state)).toBe("Using up first");
  expect(harnessState([{ ...reading, blocked: true }], undefined, DEFAULT_ROUTING, now).unknown).toBe(true);
});

it("checks reserve before filtering blocked or exhausted readings", () => {
  const over = { ...reading, usedPercent: 70, blocked: true };
  const free = { ...reading, usedPercent: 10 };
  for (const readings of [[over], [free, over], [free, { ...over, blocked: false, headroom: 0 }]]) {
    expect(harnessState(readings, 50, DEFAULT_ROUTING, now))
      .toMatchObject({ reserve: true, unknown: false, left: 30, burn: false });
  }
  // An old reading past the share still holds until its reset; once the reset is behind us it says nothing.
  const old = { ...over, updatedAt: now - 2 * hour };
  expect(harnessState([free, old], 50, DEFAULT_ROUTING, now)).toMatchObject({ reserve: true, unknown: false, left: 30 });
  expect(harnessState([free, { ...old, resetsAt: now - 1 }], 50, DEFAULT_ROUTING, now).reserve).toBe(false);
  expect(harnessState([free, old], undefined, DEFAULT_ROUTING, now).reserve).toBe(false);
});

it("opens a full bar again only when its reset came after the reading", () => {
  const full = { ...reading, usedPercent: 100, headroom: 0, updatedAt: now - 30 * 60_000 };
  expect(harnessState([{ ...full, resetsAt: now - 60_000 }], 50, DEFAULT_ROUTING, now))
    .toMatchObject({ unknown: false, reserve: false, left: 100 });
  // A reset of 0, or one already behind the reading, renews nothing: still full, still held back.
  for (const resetsAt of [0, full.updatedAt - 1]) {
    expect(harnessState([{ ...full, resetsAt }], 50, DEFAULT_ROUTING, now))
      .toMatchObject({ unknown: false, reserve: true, left: 0 });
  }
});

it("ranks burns before weight, soonest first, with zero as an opt-out", () => {
  const state = harnessState([reading], undefined, DEFAULT_ROUTING, now);
  const later = harnessState([{ ...reading, resetsAt: now + 15 * hour }], undefined, DEFAULT_ROUTING, now);
  const first = (entries: ModelRoleEntry[]) =>
    rankForRole(entries, (h) => h === "claude" ? state : later)[0];
  expect(first([codex, claude])).toBe(claude);
  expect(first([{ ...claude, weight: 0 }, codex])).toBe(codex);
  expect(rankForRole([codex, claude], (h) => h === "claude" ? state : { ...later, burn: false })[0]).toBe(claude);
});

it("breaks burn ties by plan size times left, then weight and list order", () => {
  expect(["Ultra", "Max 20x", "Max 5x", "Max", "Team", "Pro", null, "Free"]
    .map((plan) => planUnits("claude", plan))).toEqual([20, 10, 5, 5, 3, 1, 1, 0.2]);
  const state = harnessState([reading], undefined, DEFAULT_ROUTING, now);
  expect(rankForRole([codex, claude], (h) => ({ ...state, plan: h === "claude" ? "Ultra" : "Plus" }))[0]).toBe(claude);
  expect(rankForRole([claude, codex], () => state)[0]).toBe(codex);
  expect(rankForRole([claude, { ...codex, weight: 10 }], () => state)[0]).toBe(claude);
});

it("scales weight by pace, leaves unknown protected rows last and omits reserves", () => {
  const unknown = harnessState([], 50, DEFAULT_ROUTING, now);
  const state = harnessState([{ ...reading, resetsAt: now + 80 * hour }], undefined, DEFAULT_ROUTING, now);
  const boosted = { ...claude, weight: 45 };
  expect(rankForRole([cursor, codex, boosted], (h) => h === "cursor" ? unknown :
    { ...state, pace: h === "claude" ? 2 : 1 })).toEqual([boosted, codex, cursor]);
  expect(rankForRole([cursor], () => ({ ...state, reserve: true }))).toEqual([]);
});

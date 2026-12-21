import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forceAllFeaturesOn } from "../../switches/model/featureSwitches";
import {
  addHere,
  formatDistance,
  openLocationSettings,
  removePlace,
  resetRingPlacesForTests,
  ringAllowed,
  ringLabel,
  ringSentence,
  ringStatus,
  setRingMode,
  subscribeRing,
  type RingStatus,
} from "./ringPlaces";

const { invoke, isTauri, listen, powerSaving, subscribePower } = vi.hoisted(
  () => ({
    invoke: vi.fn(),
    isTauri: vi.fn(),
    listen: vi.fn(),
    powerSaving: vi.fn(),
    subscribePower: vi.fn(),
  }),
);
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));
vi.mock("../../power/model/powerMode", () => ({ powerSaving, subscribePower }));

const initial: RingStatus = {
  mode: "places",
  ring: true,
  place: null,
  reason: "noPlaces",
  permission: "unknown",
  fixAgeSecs: null,
  accuracy: null,
  places: [],
  error: null,
  saving: false,
  pollSecs: 180,
};
const away: RingStatus = { ...initial, reason: "away", ring: false };
const home: RingStatus = { ...initial, reason: "atPlace", place: "Home" };

beforeEach(() => {
  isTauri.mockReturnValue(true);
  listen.mockResolvedValue(vi.fn());
  invoke.mockImplementation(async (cmd) =>
    cmd === "ring_places_status" ? initial : undefined,
  );
  powerSaving.mockReturnValue(false);
  subscribePower.mockReturnValue(vi.fn());
});

afterEach(() => {
  resetRingPlacesForTests();
  forceAllFeaturesOn(true);
  vi.resetAllMocks();
});

it("does no native work outside Tauri and always allows cues there", () => {
  isTauri.mockReturnValue(false);
  subscribeRing(vi.fn());
  expect(ringAllowed()).toBe(true);
  expect(listen).not.toHaveBeenCalled();
  expect(invoke).not.toHaveBeenCalled();
  expect(subscribePower).not.toHaveBeenCalled();
});

it("disables the native worker once and leaves cues on when the switch is off", async () => {
  forceAllFeaturesOn(false);
  subscribeRing(vi.fn());
  expect(ringAllowed()).toBe(true);
  await vi.waitFor(() =>
    expect(invoke.mock.calls).toEqual([
      ["ring_places_set_enabled", { on: false }],
    ]),
  );
  expect(listen).not.toHaveBeenCalled();
  expect(subscribePower).not.toHaveBeenCalled();
});

it("starts on the first cue, fails open until known, then reads only the cache", async () => {
  invoke.mockImplementation(async (cmd) =>
    cmd === "ring_places_status" ? away : undefined,
  );
  expect(ringStatus()).toBeNull();
  expect(listen).not.toHaveBeenCalled();
  expect(ringAllowed()).toBe(true);
  await vi.waitFor(() => expect(ringStatus()).toBe(away));
  invoke.mockClear();
  expect(ringAllowed()).toBe(false);
  listen.mock.calls[0][1]({ payload: home });
  expect(ringAllowed()).toBe(true);
  expect(listen).toHaveBeenCalledTimes(1);
  expect(invoke).not.toHaveBeenCalled();
});

it("waits for the listener and keeps a newer event over a late initial reply", async () => {
  let ready!: () => void;
  listen.mockReturnValue(
    new Promise((resolve) => {
      ready = () => resolve(vi.fn());
    }),
  );
  let reply!: (s: RingStatus) => void;
  const pending = new Promise<RingStatus>((resolve) => {
    reply = resolve;
  });
  invoke.mockImplementation((cmd) =>
    cmd === "ring_places_status" ? pending : Promise.resolve(),
  );
  const notify = vi.fn();
  const unsubscribe = subscribeRing(notify);
  expect(listen).toHaveBeenCalledWith(
    "ring-places://status",
    expect.any(Function),
  );
  expect(invoke).not.toHaveBeenCalled();
  ready();
  await vi.waitFor(() =>
    expect(invoke).toHaveBeenCalledWith("ring_places_status"),
  );
  expect(invoke).toHaveBeenCalledWith("ring_places_set_enabled", { on: true });
  const emit = listen.mock.calls[0][1];
  emit({ payload: away });
  reply(initial);
  await pending;
  expect(ringStatus()).toBe(away);
  expect(notify).toHaveBeenCalledTimes(1);
  unsubscribe();
  emit({ payload: home });
  expect(notify).toHaveBeenCalledTimes(1);
  expect(ringStatus()).toBe(home);
});

it("sends saving at startup and only when its value changes, even with two subscribers", async () => {
  powerSaving.mockReturnValue(true);
  subscribeRing(vi.fn());
  subscribeRing(vi.fn());
  await vi.waitFor(() => expect(ringStatus()).toBe(initial));
  expect(subscribePower).toHaveBeenCalledTimes(1);
  const change = subscribePower.mock.calls[0][0];
  change();
  powerSaving.mockReturnValue(false);
  change();
  change();
  expect(
    invoke.mock.calls.filter(([cmd]) => cmd === "ring_places_set_saving"),
  ).toEqual([
    ["ring_places_set_saving", { on: true }],
    ["ring_places_set_saving", { on: false }],
  ]);
  resetRingPlacesForTests();
  expect(subscribePower.mock.results[0].value).toHaveBeenCalledTimes(1);
  expect(await listen.mock.results[0].value).toHaveBeenCalledTimes(1);
});

it("publishes each action's reply and preserves it when opening settings", async () => {
  const never = { ...initial, mode: "never", reason: "never", ring: false };
  invoke.mockResolvedValueOnce(never);
  await setRingMode("never");
  expect(invoke).toHaveBeenLastCalledWith("ring_places_set_mode", {
    mode: "never",
  });
  expect(ringStatus()).toBe(never);
  invoke.mockResolvedValueOnce(home);
  await addHere("Home");
  expect(invoke).toHaveBeenLastCalledWith("ring_places_add_here", {
    name: "Home",
    radius: null,
  });
  expect(ringStatus()).toBe(home);
  invoke.mockResolvedValueOnce(initial);
  await removePlace("Home");
  expect(invoke).toHaveBeenLastCalledWith("ring_places_remove", {
    name: "Home",
  });
  expect(ringStatus()).toBe(initial);
  await openLocationSettings();
  expect(invoke).toHaveBeenLastCalledWith("ring_places_open_settings");
  expect(ringStatus()).toBe(initial);
});

it("labels unknown, at a place, ringing and silent states", () => {
  expect([null, home, initial, away].map(ringLabel)).toEqual([
    "Alerts",
    "Home",
    "Ringing",
    "Silent",
  ]);
});

it.each<[RingStatus["reason"], RingStatus["permission"], string]>([
  ["atPlace", "granted", "Ringing: you are at Home."],
  ["always", "unknown", "Ringing everywhere."],
  ["never", "unknown", "Silent everywhere. Banners still show."],
  ["away", "granted", "Silent: not at a saved place. Banners still show."],
  ["noPlaces", "unknown", "Ringing: no saved places yet."],
  ["denied", "off", "Ringing: Location Services are off on this Mac."],
  ["denied", "denied", "Ringing: location is off for MonoCode."],
  ["noFix", "prompt", "Ringing until you allow location for MonoCode."],
  ["noFix", "granted", "Ringing: finding where you are…"],
])("explains %s with permission %s", (reason, permission, sentence) => {
  expect(ringSentence({ ...home, reason, permission })).toBe(sentence);
});

it.each([
  [null, null],
  [0, "0 m away"],
  [119.6, "120 m away"],
  [999, "999 m away"],
  [1000, "1.0 km away"],
  [1420, "1.4 km away"],
] as const)("formats %s metres", (distance, label) => {
  expect(formatDistance(distance)).toBe(label);
});

it("retries the start after a failed first try", async () => {
  listen.mockRejectedValueOnce(new Error("no bridge yet"));
  subscribeRing(vi.fn());
  await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(1));
  await Promise.resolve();
  expect(ringAllowed()).toBe(true);
  await vi.waitFor(() => expect(listen).toHaveBeenCalledTimes(2));
  await vi.waitFor(() => expect(ringStatus()).toEqual(initial));
});

it("drops an action reply older than the latest event", async () => {
  let emit: ((event: { payload: RingStatus }) => void) | undefined;
  listen.mockImplementation(async (_name, fn) => {
    emit = fn;
    return vi.fn();
  });
  let reply: ((value: RingStatus) => void) | undefined;
  invoke.mockImplementation(async (cmd) => {
    if (cmd === "ring_places_status") return { ...initial, rev: 1 };
    if (cmd === "ring_places_add_here") {
      return new Promise<RingStatus>((resolve) => {
        reply = resolve;
      });
    }
    return undefined;
  });
  subscribeRing(vi.fn());
  await vi.waitFor(() => expect(ringStatus()?.rev).toBe(1));
  const adding = addHere("Cafe");
  await vi.waitFor(() => expect(reply).toBeDefined());
  emit?.({ payload: { ...away, rev: 3 } });
  reply?.({ ...home, rev: 2 });
  await adding;
  expect(ringStatus()?.reason).toBe("away");
  expect(ringAllowed()).toBe(false);
});

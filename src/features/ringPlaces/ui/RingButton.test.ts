// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { forceAllFeaturesOn } from "../../switches/model/featureSwitches";
import { resetRingPlacesForTests, type RingStatus } from "../model/ringPlaces";
import { RingButton } from "./RingButton";

const { invoke, isTauri, listen } = vi.hoisted(() => ({
  invoke: vi.fn(),
  isTauri: vi.fn(),
  listen: vi.fn(),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke, isTauri }));
vi.mock("@tauri-apps/api/event", () => ({ listen }));

const initial: RingStatus = {
  mode: "places",
  ring: true,
  reason: "noPlaces",
  place: null,
  permission: "unknown",
  fixAgeSecs: null,
  accuracy: null,
  places: [],
  error: null,
  saving: false,
  pollSecs: 180,
};
const home: RingStatus = {
  ...initial,
  reason: "atPlace",
  place: "Home",
  permission: "granted",
  places: [
    { name: "Home", radius: 150, located: true, distance: 12, here: true },
    { name: "Work", radius: 150, located: false, distance: null, here: false },
  ],
};

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  isTauri.mockReturnValue(true);
  listen.mockResolvedValue(vi.fn());
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetRingPlacesForTests();
  forceAllFeaturesOn(true);
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

async function render(status = initial, inset = false) {
  invoke.mockImplementation(async (cmd) =>
    cmd === "ring_places_status" ? status : undefined,
  );
  await act(async () => root.render(createElement(RingButton, { inset })));
}

function button(label: string) {
  return [...document.querySelectorAll("button")].find(
    (el) => el.textContent === label || el.getAttribute("aria-label") === label,
  )!;
}

const trigger = () =>
  container.querySelector<HTMLButtonElement>("[data-ring-button]")!;
const panel = () => document.querySelector<HTMLElement>("[data-ring-panel]")!;
const open = () => act(() => trigger().click());

it("renders nothing outside Tauri", async () => {
  isTauri.mockReturnValue(false);
  await render();
  expect(container.childElementCount).toBe(0);
  expect(invoke).not.toHaveBeenCalled();
});

it("hides the chip when the feature is disabled", async () => {
  forceAllFeaturesOn(false);
  await render();
  expect(container.childElementCount).toBe(0);
  expect(invoke).toHaveBeenCalledWith("ring_places_set_enabled", { on: false });
});

it("keeps ringing if the first snapshot fails and updates on the next event", async () => {
  invoke.mockImplementation(async (cmd) => {
    if (cmd === "ring_places_status") throw new Error("Unavailable");
  });
  await act(async () => root.render(createElement(RingButton)));
  expect(trigger().getAttribute("aria-label")).toBe("Alert sounds: Alerts");
  expect(trigger().dataset.ring).toBe("true");
  open();
  expect(panel()).not.toBeNull();
  act(() => listen.mock.calls[0][1]({ payload: home }));
  expect(panel().textContent).toContain("Ringing: you are at Home.");
});

it("opens immediately from the cache and follows native status while open", async () => {
  await render(home, true);
  expect(trigger().getAttribute("aria-label")).toBe("Alert sounds: Home");
  expect(trigger().dataset.ring).toBe("true");
  expect(trigger().classList.contains("rounded-full")).toBe(true);
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  invoke.mockClear();
  open();
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(panel().getAttribute("aria-label")).toBe("Alert sounds");
  expect(panel().textContent).toContain("Ringing: you are at Home.");
  expect(invoke).not.toHaveBeenCalled();
  const rows = panel().querySelectorAll("[data-ring-place-row]");
  expect(rows[0].textContent).toContain("here");
  expect(rows[0].textContent).toContain("12 m away");
  expect(rows[1].textContent).toContain("No point saved");
  act(() =>
    listen.mock.calls[0][1]({
      payload: {
        ...home,
        ring: false,
        reason: "away",
        place: null,
        saving: true,
      },
    }),
  );
  expect(trigger().dataset.ring).toBe("false");
  expect(trigger().textContent).toBe("Silent");
  expect(panel().dataset.ringSaving).toBe("true");
  act(() => {
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
  });
  expect(panel()).toBeNull();
});

it("selects a ring mode and shows the returned decision", async () => {
  await render();
  open();
  const modes = panel().querySelectorAll('[role="radiogroup"] [role="radio"]');
  expect([...modes].map((el) => el.textContent)).toEqual([
    "Saved places",
    "Always",
    "Never",
  ]);
  expect(modes[0].getAttribute("aria-checked")).toBe("true");
  invoke.mockResolvedValueOnce({
    ...initial,
    mode: "never",
    reason: "never",
    ring: false,
  });
  await act(async () => button("Never").click());
  expect(invoke).toHaveBeenCalledWith("ring_places_set_mode", {
    mode: "never",
  });
  expect(modes[2].getAttribute("aria-checked")).toBe("true");
  expect(trigger().getAttribute("aria-label")).toBe("Alert sounds: Silent");
  invoke.mockResolvedValueOnce(initial);
  await act(async () => {
    modes[2].dispatchEvent(
      new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }),
    );
  });
  expect(document.activeElement).toBe(modes[0]);
  expect(modes[0].getAttribute("aria-checked")).toBe("true");
});

it("requires a nonblank name, prevents duplicate submissions and clears on success", async () => {
  await render();
  open();
  expect(panel().textContent).toContain("No places yet. Add this one below.");
  const input = panel().querySelector<HTMLInputElement>(
    'input[aria-label="Place name"]',
  )!;
  const type = (value: string) =>
    act(() => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value",
      )!.set!.call(input, value);
      input.dispatchEvent(new Event("input", { bubbles: true }));
    });
  expect(input.maxLength).toBe(40);
  expect(input.placeholder).toBe("Name this place, e.g. Uni");
  const add = button("Add this place");
  expect(add.disabled).toBe(true);
  type("  ");
  expect(add.disabled).toBe(true);
  type(" Home ");
  expect(add.disabled).toBe(false);
  let finish!: (status: RingStatus) => void;
  invoke.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  act(() => add.click());
  expect(invoke).toHaveBeenCalledWith("ring_places_add_here", {
    name: "Home",
    radius: null,
  });
  expect(add.disabled).toBe(true);
  act(() => trigger().click());
  open();
  expect(button("Add this place").disabled).toBe(true);
  expect(panel().querySelector("input")!.disabled).toBe(true);
  await act(async () => finish(home));
  expect(panel().querySelector("input")!.value).toBe("");
  expect(button("Remove Home")).toBeDefined();
});

it("removes the named place and displays both native and action errors", async () => {
  await render({ ...home, error: "Unable to read places" });
  open();
  const alert = () => panel().querySelector('[role="alert"]')?.textContent;
  expect(alert()).toBe("Unable to read places");
  invoke.mockRejectedValueOnce("Could not save");
  await act(async () => button("Remove Work").click());
  expect(invoke).toHaveBeenCalledWith("ring_places_remove", { name: "Work" });
  expect(alert()).toBe("Could not save");
  invoke.mockResolvedValueOnce({ ...home, places: [home.places[0]] });
  await act(async () => button("Remove Work").click());
  expect(button("Remove Work")).toBeUndefined();
  expect(alert()).toBeUndefined();
});

it.each([
  ["places", "denied", true],
  ["places", "off", true],
  ["places", "granted", false],
  ["places", "prompt", false],
  ["always", "denied", false],
  ["never", "off", false],
] as const)(
  "gates location settings for %s / %s",
  async (mode, permission, shown) => {
    await render({ ...initial, mode, permission });
    open();
    const settings = button("Open Location settings");
    expect(Boolean(settings)).toBe(shown);
    if (shown) {
      await act(async () => settings.click());
      expect(invoke).toHaveBeenCalledWith("ring_places_open_settings");
    }
  },
);

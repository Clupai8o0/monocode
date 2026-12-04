// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  POWER_MODE_DEFAULT,
  POWER_MODE_KEY,
  POWER_SAVING_CHANGE_EVENT,
  loadPowerMode,
  powerClock,
  powerInterval,
  powerSaving,
  powerState,
  savePowerMode,
  setSystemLowPower,
  subscribePower,
  type PowerMode,
} from "./powerMode";

function resetModule() {
  vi.resetModules();
  localStorage.clear();
  delete document.documentElement.dataset.power;
}

async function importFresh(setup?: () => void) {
  resetModule();
  setup?.();
  return import("./powerMode");
}

afterEach(() => {
  vi.restoreAllMocks();
  resetModule();
  return import("./powerMode").then((mod) => {
    mod.savePowerMode(POWER_MODE_DEFAULT);
  });
});

describe("loadPowerMode and defaults", () => {
  it("uses follow when storage is empty", () => {
    expect(loadPowerMode()).toBe("follow");
    expect(powerState()).toEqual({
      mode: "follow",
      systemLowPower: false,
      saving: false,
    });
  });

  it("maps a bad stored value to follow", async () => {
    localStorage.setItem(POWER_MODE_KEY, "invalid");
    const mod = await importFresh();
    expect(mod.loadPowerMode()).toBe("follow");
  });

  it("reads a valid stored value on first import", async () => {
    const mod = await importFresh(() => {
      localStorage.setItem(POWER_MODE_KEY, "always");
    });
    expect(mod.loadPowerMode()).toBe("always");
    expect(mod.powerSaving()).toBe(true);
  });
});

describe("saving truth table", () => {
  const cases: {
    mode: PowerMode;
    systemLowPower: boolean;
    saving: boolean;
  }[] = [
    { mode: "follow", systemLowPower: false, saving: false },
    { mode: "follow", systemLowPower: true, saving: true },
    { mode: "always", systemLowPower: false, saving: true },
    { mode: "always", systemLowPower: true, saving: true },
    { mode: "never", systemLowPower: false, saving: false },
    { mode: "never", systemLowPower: true, saving: false },
  ];

  it.each(cases)(
    "mode=$mode system=$systemLowPower -> saving=$saving",
    ({ mode, systemLowPower, saving }) => {
      savePowerMode("never");
      setSystemLowPower(false, "test:reset");
      vi.spyOn(console, "info").mockImplementation(() => {});

      savePowerMode(mode);
      setSystemLowPower(systemLowPower, "test");

      expect(powerSaving()).toBe(saving);
      expect(powerState().saving).toBe(saving);
    },
  );
});

describe("persistence across module reload", () => {
  it("re-reads the saved mode after resetModules", async () => {
    savePowerMode("never");
    expect(localStorage.getItem(POWER_MODE_KEY)).toBe("never");

    const mod = await importFresh(() => {
      localStorage.setItem(POWER_MODE_KEY, "never");
    });
    expect(mod.loadPowerMode()).toBe("never");
    expect(mod.powerSaving()).toBe(false);
  });
});

describe("document dataset", () => {
  it("sets data-power while saving and clears it when not", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    expect(document.documentElement.dataset.power).toBeUndefined();

    savePowerMode("always");
    expect(document.documentElement.dataset.power).toBe("saving");

    savePowerMode("never");
    expect(document.documentElement.dataset.power).toBeUndefined();

    savePowerMode("follow");
    setSystemLowPower(true, "test");
    expect(document.documentElement.dataset.power).toBe("saving");

    setSystemLowPower(false, "test");
    expect(document.documentElement.dataset.power).toBeUndefined();
  });
});

describe("subscribePower", () => {
  it("notifies once per real change and skips no-ops", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const listener = vi.fn();
    const unsubscribe = subscribePower(listener);

    savePowerMode("always");
    expect(listener).toHaveBeenCalledTimes(1);

    savePowerMode("always");
    expect(listener).toHaveBeenCalledTimes(1);

    // The system state changed (Settings shows it), though saving did not.
    setSystemLowPower(true, "test");
    expect(listener).toHaveBeenCalledTimes(2);

    savePowerMode("follow");
    expect(listener).toHaveBeenCalledTimes(3);

    setSystemLowPower(true, "test");
    expect(listener).toHaveBeenCalledTimes(3);

    unsubscribe();
  });

  it("reloads mode from another window via storage", () => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    const listener = vi.fn();
    const unsubscribe = subscribePower(listener);

    localStorage.setItem(POWER_MODE_KEY, "never");
    window.dispatchEvent(new StorageEvent("storage", { key: POWER_MODE_KEY }));
    expect(listener).toHaveBeenCalledTimes(1);
    expect(loadPowerMode()).toBe("never");

    window.dispatchEvent(new StorageEvent("storage", { key: "unrelated" }));
    expect(listener).toHaveBeenCalledTimes(1);

    unsubscribe();
  });
});

describe("powerInterval and powerClock", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    savePowerMode("never");
    setSystemLowPower(false, "reset");
  });

  it("returns full-speed intervals when not saving", () => {
    expect(powerInterval(500)).toBe(500);
    expect(powerClock(250)).toBe(250);
    expect(powerClock(2_000)).toBe(2_000);
  });

  it("stretches intervals while saving", () => {
    savePowerMode("always");
    expect(powerInterval(500)).toBe(10_000);
    expect(powerInterval(5_000)).toBe(20_000);
    expect(powerClock(500)).toBe(5_000);
    expect(powerClock(2_000)).toBe(8_000);
  });
});

describe("logging", () => {
  beforeEach(() => {
    savePowerMode("never");
    setSystemLowPower(false, "reset");
  });

  it("logs only when saving flips", () => {
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    savePowerMode("always");
    expect(info).toHaveBeenCalledWith("[power] saving on (setting:always)");

    savePowerMode("never");
    expect(info).toHaveBeenCalledWith("[power] saving off (setting:never)");

    info.mockClear();
    savePowerMode("follow");
    setSystemLowPower(true, "system");
    expect(info).toHaveBeenCalledWith("[power] saving on (system)");

    info.mockClear();
    setSystemLowPower(true, "system");
    expect(info).not.toHaveBeenCalled();

    savePowerMode("follow");
    expect(info).not.toHaveBeenCalled();
  });
});

describe("custom event", () => {
  beforeEach(() => {
    vi.spyOn(console, "info").mockImplementation(() => {});
    savePowerMode("never");
    setSystemLowPower(false, "reset");
  });

  it("dispatches POWER_SAVING_CHANGE_EVENT with the new state", () => {
    const handler = vi.fn();
    window.addEventListener(POWER_SAVING_CHANGE_EVENT, handler);

    savePowerMode("always");
    expect(handler).toHaveBeenCalledTimes(1);
    expect(
      (handler.mock.calls[0][0] as CustomEvent).detail.saving,
    ).toBe(true);

    window.removeEventListener(POWER_SAVING_CHANGE_EVENT, handler);
  });
});
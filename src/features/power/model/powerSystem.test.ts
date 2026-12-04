import { afterEach, describe, expect, it, vi } from "vitest";
import type { UnlistenFn } from "@tauri-apps/api/event";

const mocks = vi.hoisted(() => ({
  handlers: new Map<string, (event: { payload: boolean }) => void>(),
  invoke: vi.fn(),
  listen: vi.fn(),
}));

vi.mock("@tauri-apps/api/core", () => ({ invoke: mocks.invoke }));
vi.mock("@tauri-apps/api/event", () => ({ listen: mocks.listen }));
vi.mock("./powerMode", () => ({
  setSystemLowPower: vi.fn(),
}));

async function loadPowerSystem() {
  vi.resetModules();
  return import("./powerSystem");
}

async function flush() {
  await Promise.resolve();
  await Promise.resolve();
}

afterEach(() => {
  mocks.handlers.clear();
  mocks.invoke.mockReset();
  mocks.listen.mockReset();
  vi.restoreAllMocks();
});

describe("startPowerSystemWatch", () => {
  it("applies the initial invoke value", async () => {
    mocks.invoke.mockResolvedValue(true);
    const stop = vi.fn();
    mocks.listen.mockImplementation(
      async (name: string, handler: (event: { payload: boolean }) => void) => {
        mocks.handlers.set(name, handler);
        return stop;
      },
    );

    const { startPowerSystemWatch } = await loadPowerSystem();
    const { setSystemLowPower } = await import("./powerMode");
    const dispose = await startPowerSystemWatch();
    await flush();

    expect(mocks.invoke).toHaveBeenCalledWith("power_low_power_mode");
    expect(setSystemLowPower).toHaveBeenCalledWith(true, "system:start");
    dispose();
  });

  it("flips state when a low-power event arrives", async () => {
    mocks.invoke.mockResolvedValue(false);
    mocks.listen.mockImplementation(
      async (name: string, handler: (event: { payload: boolean }) => void) => {
        mocks.handlers.set(name, handler);
        return vi.fn();
      },
    );

    const { startPowerSystemWatch } = await loadPowerSystem();
    const { setSystemLowPower } = await import("./powerMode");
    await startPowerSystemWatch();
    await flush();

    vi.mocked(setSystemLowPower).mockClear();
    mocks.handlers.get("power://low-power-mode")?.({ payload: true });
    expect(setSystemLowPower).toHaveBeenCalledWith(true, "system");
  });

  it("keeps false when invoke fails", async () => {
    mocks.invoke.mockRejectedValue(new Error("not tauri"));
    mocks.listen.mockResolvedValue(vi.fn());
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

    const { startPowerSystemWatch } = await loadPowerSystem();
    const { setSystemLowPower } = await import("./powerMode");
    await startPowerSystemWatch();
    await flush();

    expect(warn).toHaveBeenCalled();
    expect(setSystemLowPower).not.toHaveBeenCalled();
  });

  it("disposer unlistens", async () => {
    const unlisten = vi.fn() as UnlistenFn;
    mocks.invoke.mockResolvedValue(false);
    mocks.listen.mockResolvedValue(unlisten);

    const { startPowerSystemWatch } = await loadPowerSystem();
    const dispose = await startPowerSystemWatch();
    await flush();

    dispose();
    expect(unlisten).toHaveBeenCalledTimes(1);
  });
});
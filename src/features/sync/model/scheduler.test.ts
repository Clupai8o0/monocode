// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { syncOnce } from "./sync";
import { startSync, configureSync, syncNow, syncStatus } from "./scheduler";
import { savePinnedProjects } from "../../projects/model/recents";
import { saveThemePreference } from "../../settings/model/appearance";
import { SOUL_CHANGED } from "../../monos/model/monoFiles";

vi.mock("./sync", () => ({ syncOnce: vi.fn(async () => ({})) }));
let stop: () => void;
afterEach(() => {
  stop?.();
  vi.useRealTimers();
  vi.clearAllMocks();
  localStorage.clear();
});

it("starts off, pulls on launch, throttles focus, debounces writes and stops immediately", async () => {
  vi.useFakeTimers();
  stop = startSync(vi.fn());
  expect(syncStatus().enabled).toBe(false);
  expect(syncOnce).not.toHaveBeenCalled();
  configureSync("book", true);
  await vi.advanceTimersByTimeAsync(0);
  expect(syncOnce).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(syncOnce).toHaveBeenCalledTimes(1);
  window.dispatchEvent(new Event("focus"));
  await vi.advanceTimersByTimeAsync(0);
  expect(syncOnce).toHaveBeenCalledTimes(2);
  savePinnedProjects(["/first"]);
  await vi.advanceTimersByTimeAsync(3000);
  savePinnedProjects(["/second"]);
  await vi.advanceTimersByTimeAsync(4999);
  expect(syncOnce).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(1);
  expect(syncOnce).toHaveBeenCalledTimes(3);
  saveThemePreference("light");
  await vi.advanceTimersByTimeAsync(5000);
  expect(syncOnce).toHaveBeenCalledTimes(4);
  configureSync("book", false);
  syncNow();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(syncOnce).toHaveBeenCalledTimes(4);
  configureSync("book", true);
  stop();
  stop = startSync(vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(syncOnce).toHaveBeenCalledTimes(5);
});

it("reports errors without credentials and lets Sync now retry immediately", async () => {
  vi.useFakeTimers();
  configureSync("book", true);
  vi.mocked(syncOnce).mockRejectedValueOnce(new Error("offline secret"));
  stop = startSync(vi.fn());
  await vi.advanceTimersByTimeAsync(0);
  expect(syncStatus().error).toContain("hub");
  expect(syncStatus().error).not.toContain("secret");
  expect(syncStatus().lastSynced).toBeFalsy();
  syncNow();
  await vi.advanceTimersByTimeAsync(0);
  expect(syncStatus().error).toBeFalsy();
  expect(syncStatus().lastSynced).toBe(Date.now());
});

it("keeps a SOUL edit queued when it arrives during a sync", async () => {
  vi.useFakeTimers();
  configureSync("book", true);
  vi.mocked(syncOnce).mockImplementationOnce(async (_machine, _base, _active, applied) => {
    window.dispatchEvent(new Event(SOUL_CHANGED));
    applied?.();
    return {} as Awaited<ReturnType<typeof syncOnce>>;
  });
  stop = startSync(vi.fn());
  await vi.advanceTimersByTimeAsync(5000);
  expect(syncOnce).toHaveBeenCalledTimes(2);
});

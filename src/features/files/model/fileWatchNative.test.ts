import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const statFiles = vi.hoisted(() => vi.fn());
vi.mock("../../../platform/tauri/fs", () => ({ statFiles }));

import { setSystemLowPower } from "../../power/model/powerMode";
import { setFileWatchBackend, watchFile } from "./fileWatch";

const REMOTE = "remote://host/a.txt";

describe("native file watch", () => {
  const stops: Array<() => void> = [];
  const setWatched = vi.fn(async (_paths: string[]) => {});
  let emit: (paths: string[]) => void = () => {};
  const listenChanges = vi.fn(async (cb: (paths: string[]) => void) => {
    emit = cb;
    return () => {};
  });

  beforeEach(() => {
    vi.useFakeTimers();
    statFiles.mockResolvedValue([]);
    setFileWatchBackend({ setWatched, listenChanges });
  });
  afterEach(() => {
    while (stops.length > 0) stops.pop()?.();
    setSystemLowPower(false, "test");
    vi.useRealTimers();
    setFileWatchBackend();
    setWatched.mockClear();
    listenChanges.mockClear();
    statFiles.mockReset();
  });

  it("sends local paths only, once per microtask", async () => {
    stops.push(watchFile("/a.txt", () => {}));
    stops.push(watchFile("/b.txt", () => {}));
    stops.push(watchFile(REMOTE, () => {}));
    await Promise.resolve();
    expect(setWatched).toHaveBeenCalledTimes(1);
    expect(setWatched).toHaveBeenLastCalledWith(["/a.txt", "/b.txt"]);
    stops.pop()?.();
    stops.pop()?.();
    await Promise.resolve();
    expect(setWatched).toHaveBeenLastCalledWith(["/a.txt"]);
  });

  it("notifies the listener once on an editor-files-changed event", async () => {
    const changed = vi.fn();
    stops.push(watchFile("/a.txt", changed));
    await Promise.resolve();
    expect(listenChanges).toHaveBeenCalledTimes(1);
    emit(["/a.txt", "/other.txt"]);
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it("backup polls local files every 5 s and not in power saving", async () => {
    stops.push(watchFile("/a.txt", () => {}));
    await vi.advanceTimersByTimeAsync(0);
    const base = statFiles.mock.calls.length;
    await vi.advanceTimersByTimeAsync(4999);
    expect(statFiles).toHaveBeenCalledTimes(base);
    await vi.advanceTimersByTimeAsync(1);
    expect(statFiles).toHaveBeenCalledTimes(base + 1);
    setSystemLowPower(true, "test");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(statFiles).toHaveBeenCalledTimes(base + 1);
  });

  it("polls remote files every 1.5 s, every 5 s in power saving, stops when unwatched", async () => {
    const stop = watchFile(REMOTE, () => {});
    await vi.advanceTimersByTimeAsync(0);
    const base = statFiles.mock.calls.length;
    await vi.advanceTimersByTimeAsync(1500);
    expect(statFiles).toHaveBeenCalledTimes(base + 1);
    setSystemLowPower(true, "test");
    await vi.advanceTimersByTimeAsync(4999);
    expect(statFiles).toHaveBeenCalledTimes(base + 1);
    await vi.advanceTimersByTimeAsync(1);
    expect(statFiles).toHaveBeenCalledTimes(base + 2);
    stop();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(statFiles).toHaveBeenCalledTimes(base + 2);
  });
});

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { refreshHarnessCatalogs } from "../../../integrations/harness/core/registry";
import {
  resetPickerCatalogRefreshes,
  startCatalogAutoRefresh,
  takeStaleCatalogs,
} from "./catalogAutoRefresh";
import type { HarnessId } from "./session";

vi.mock("../../../integrations/harness/core/registry", () => ({
  isLiveHarness: (id: HarnessId) => id !== "pi",
  refreshHarnessCatalogs: vi.fn(),
}));

const MINUTE = 60_000;

class FakeDocument extends EventTarget {
  visibilityState: DocumentVisibilityState = "visible";
}

describe("catalog auto refresh", () => {
  let target: EventTarget;
  let doc: FakeDocument;
  let ids: HarnessId[];
  let stop: () => void;
  const harnesses = vi.fn(() => ids);
  const refresh = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    vi.clearAllMocks();
    resetPickerCatalogRefreshes();
    target = new EventTarget();
    doc = new FakeDocument();
    ids = ["codex"];
  });

  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it("forces a boot refresh once per live harness", () => {
    stop = startCatalogAutoRefresh({
      target,
      doc,
      harnesses: () => ["codex", "pi", "codex"],
    });
    expect(refreshHarnessCatalogs).toHaveBeenCalledExactlyOnceWith(["codex"], {
      force: true,
    });
  });

  it("reads the current sessions on focus and shares the picker throttle", () => {
    stop = startCatalogAutoRefresh({ target, doc, refresh, harnesses });
    ids = ["codex", "claude"];
    target.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenNthCalledWith(2, ["claude"]);
    expect(takeStaleCatalogs(ids).stale).toEqual([]);

    vi.advanceTimersByTime(5 * MINUTE - 1);
    target.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(1);
    target.dispatchEvent(new Event("focus"));
    expect(refresh).toHaveBeenLastCalledWith(ids);
  });

  it("skips hidden ticks and refreshes when the document becomes visible", () => {
    stop = startCatalogAutoRefresh({ target, doc, refresh, harnesses });
    vi.advanceTimersByTime(5 * MINUTE);
    doc.visibilityState = "hidden";
    doc.dispatchEvent(new Event("visibilitychange"));
    vi.advanceTimersByTime(30 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(1);
    doc.visibilityState = "visible";
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(refresh).toHaveBeenCalledTimes(2);
  });

  it("refreshes every 30 minutes while visible", () => {
    stop = startCatalogAutoRefresh({ target, doc, refresh, harnesses });
    vi.advanceTimersByTime(30 * MINUTE - 1);
    expect(refresh).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1);
    expect(refresh).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(3);
  });

  it("removes both listeners and the interval on stop", () => {
    stop = startCatalogAutoRefresh({
      target,
      doc,
      refresh,
      harnesses,
      intervalMs: 5 * MINUTE,
    });
    vi.advanceTimersByTime(5 * MINUTE);
    expect(refresh).toHaveBeenCalledTimes(2);
    stop();
    expect(vi.getTimerCount()).toBe(0);
    vi.advanceTimersByTime(5 * MINUTE);
    target.dispatchEvent(new Event("focus"));
    doc.dispatchEvent(new Event("visibilitychange"));
    expect(harnesses).toHaveBeenCalledTimes(2);
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { fingerprint } from "./fingerprint";
import { ErrorBoundary } from "./ErrorBoundary";
import { installGlobalErrorCapture, report, type ErrorEntry } from "./report";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let uninstall: () => void;
const mockedInvoke = vi.mocked(invoke);
function entries(): ErrorEntry[] {
  return mockedInvoke.mock.calls.flatMap(
    ([, args]) => (args as { entries: ErrorEntry[] }).entries,
  );
}

beforeEach(() => {
  vi.useFakeTimers();
  mockedInvoke.mockReset().mockResolvedValue(undefined);
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  uninstall = installGlobalErrorCapture();
});

afterEach(() => {
  uninstall();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("error reporting", () => {
  it("uses the first WebKit frame, including stacks with no error header", () => {
    const first = fingerprint(
      "ui:test",
      "failed",
      "first@http://localhost/a.js:1:2\nsecond@http://localhost/a.js:5:6",
    );
    const next = fingerprint(
      "ui:test",
      "failed",
      "first@http://localhost/b.js:20:2\nchanged@http://localhost/a.js:5:6",
    );
    expect(first).toBe(next);
    expect(first).not.toBe(
      fingerprint("ui:test", "failed", "other@http://localhost/a.js:1:2"),
    );
  });

  it("uses a native WebKit first frame instead of the later caller", () => {
    expect(
      fingerprint(
        "ui:test",
        "failed",
        "parse@[native code]\nfirst@file:///a.js:1:2",
      ),
    ).toBe(
      fingerprint(
        "ui:test",
        "failed",
        "parse@[native code]\nchanged@file:///b.js:9:3",
      ),
    );
  });
  it.each([
    [new Error("broken"), "broken"],
    ["broken string", "broken string"],
    [{ code: "ENOENT" }, '{"code":"ENOENT"}'],
    [undefined, "undefined"],
    [null, "null"],
    [17, "17"],
    [true, "true"],
  ])("normalises %s", async (value, message) => {
    report(value, "test:normalise", { attempt: 1 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(entries()[0]).toMatchObject({
      message,
      where: "test:normalise",
      kind: "reported",
      extra: { attempt: 1 },
      appVersion: "0.16.0",
    });
    expect(Number.isNaN(Date.parse(entries()[0].time))).toBe(false);
    if (value instanceof Error) {
      expect(entries()[0].stack).toContain("Error: broken");
    }
  });

  it("never throws for cycles, hostile objects or a throwing console", () => {
    const cycle: { self?: unknown } = {};
    cycle.self = cycle;
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("getter");
        },
      },
    );
    vi.mocked(console.error).mockImplementation(() => {
      throw new Error("console");
    });
    for (const value of [cycle, hostile, Symbol("oops"), 1n]) {
      expect(() => report(value, "test:hostile")).not.toThrow();
    }
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()).toHaveLength(4);
  });

  it("normalises an Error with a non-string stack", () => {
    const error = new Error("broken stack");
    Object.defineProperty(error, "stack", { value: { bad: true } });
    expect(() => report(error, "test:normalise")).not.toThrow();
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()[0]).toMatchObject({ message: "broken stack" });
    expect(entries()[0].stack).toBeUndefined();
  });

  it("masks ids, numbers and paths while preserving the first frame function", () => {
    const send = (message: string, where: string, stack: string) => {
      const error = new Error(message);
      error.stack = stack;
      report(error, where);
    };
    send(
      "Failed 12 uuid 123e4567-e89b-12d3-a456-426614174000 hex 0xabc123 file /Users/a/src/a.ts",
      "harness:spawn",
      "Error: failed\n    at spawnChild (/src/a.ts:12:3)",
    );
    send(
      "Failed 99 uuid 987e6543-e21b-43d3-b456-526614174001 hex 0xdef456 file /home/b/src/b.ts",
      "harness:spawn",
      "Error: failed\n    at spawnChild (/src/b.ts:900:7)",
    );
    send(
      "Different failure",
      "harness:spawn",
      "Error: failed\n    at spawnChild (/src/a.ts:1:2)",
    );
    send(
      "Different failure",
      "ui:load",
      "Error: failed\n    at spawnChild (/src/a.ts:1:2)",
    );
    send(
      "Different failure",
      "ui:load",
      "Error: failed\n    at otherFunction (/src/a.ts:1:2)",
    );
    window.dispatchEvent(new Event("pagehide"));
    const ids = entries().map((entry) => entry.fingerprint);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids)).toHaveLength(4);
  });

  it("batches for at most one second and flushes immediately on pagehide", async () => {
    report("one", "test:batch");
    await vi.advanceTimersByTimeAsync(900);
    report("two", "test:batch");
    expect(mockedInvoke).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(100);
    expect(mockedInvoke).toHaveBeenCalledTimes(1);
    expect(entries()).toHaveLength(2);
    report("three", "test:batch");
    window.dispatchEvent(new Event("pagehide"));
    expect(mockedInvoke).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(mockedInvoke).toHaveBeenCalledTimes(2);
    expect(mockedInvoke.mock.calls[0][0]).toBe("error_log_append");
  });

  it("splits a burst into calls of at most 100", () => {
    for (let i = 0; i < 205; i += 1) {
      report(`failure ${i}`, "test:burst");
    }
    window.dispatchEvent(new Event("pagehide"));
    expect(
      mockedInvoke.mock.calls.map(
        ([, args]) => (args as { entries: unknown[] }).entries.length,
      ),
    ).toEqual([100, 100, 5]);
  });

  it("logs invoke failure once without recursively capturing it", async () => {
    mockedInvoke.mockRejectedValue(new Error("IPC unavailable"));
    report("first", "test:ipc");
    await vi.advanceTimersByTimeAsync(1000);
    report("second", "test:ipc");
    await vi.advanceTimersByTimeAsync(5000);
    expect(mockedInvoke).toHaveBeenCalledTimes(2);
    expect(entries().map((entry) => entry.message)).toEqual([
      "first",
      "second",
    ]);
    expect(
      vi
        .mocked(console.error)
        .mock.calls.filter(
          ([message]) => message === "Error log append failed",
        ),
    ).toHaveLength(1);
  });

  it("captures global errors and rejections and removes all handlers", () => {
    window.dispatchEvent(
      new ErrorEvent("error", { error: new Error("window failed") }),
    );
    const rejection = new Event("unhandledrejection");
    Object.defineProperty(rejection, "reason", { value: { code: "rejected" } });
    window.dispatchEvent(rejection);
    window.dispatchEvent(new ErrorEvent("error", { message: "message only" }));
    window.dispatchEvent(new Event("pagehide"));
    expect(entries().map(({ where, kind }) => ({ where, kind }))).toEqual([
      { where: "window:error", kind: "error" },
      { where: "window:unhandledrejection", kind: "rejection" },
      { where: "window:error", kind: "error" },
    ]);
    uninstall();
    window.dispatchEvent(
      new ErrorEvent("error", { message: "after uninstall" }),
    );
    window.dispatchEvent(rejection);
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()).toHaveLength(3);
  });

  it("shares installations and removes pagehide after the final uninstall", async () => {
    const second = installGlobalErrorCapture();
    uninstall();
    uninstall();
    window.dispatchEvent(new ErrorEvent("error", { message: "once" }));
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()).toHaveLength(1);
    second();
    report("timer only", "test:uninstalled");
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(entries()).toHaveLength(2);
  });

  it("reports boundary failures and renders a reload panel", () => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    const reload = vi
      .spyOn(window.location, "reload")
      .mockImplementation(() => undefined);
    function Broken(): never {
      throw new Error("render failed");
    }
    act(() =>
      root.render(createElement(ErrorBoundary, null, createElement(Broken))),
    );
    expect(container.textContent).toContain("Something broke here.");
    expect(container.querySelector("button")?.textContent).toBe("Reload");
    act(() => container.querySelector("button")?.click());
    expect(reload).toHaveBeenCalledOnce();
    window.dispatchEvent(new Event("pagehide"));
    expect(entries()).toContainEqual(
      expect.objectContaining({
        kind: "boundary",
        where: "ui:boundary",
        message: "render failed",
      }),
    );
    act(() => root.unmount());
  });
});

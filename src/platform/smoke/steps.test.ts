// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { runSmokeStep } from "./steps";

function stepCtx(overrides: {
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
} = {}) {
  let t = 0;
  const now = overrides.now ?? (() => t);
  const sleep =
    overrides.sleep ??
    (async (ms: number) => {
      t += ms;
    });
  return {
    launchedAtMs: 0,
    now,
    sleep,
    invoke: vi.fn(),
  };
}

function mockVisibleLayout() {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({
    width: 100,
    height: 20,
  } as DOMRect);
}

describe("measure", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("records the delay of text appearing after a click", async () => {
    mockVisibleLayout();
    vi.useFakeTimers();
    const ctx = {
      launchedAtMs: 0,
      now: () => performance.now(),
      sleep: async (ms: number) => {
        await vi.advanceTimersByTimeAsync(ms);
      },
      invoke: vi.fn(),
    };

    document.body.innerHTML = `<button>Go</button>`;
    document.querySelector("button")!.addEventListener("click", () => {
      setTimeout(() => {
        const el = document.createElement("div");
        el.textContent = "hello";
        document.body.appendChild(el);
      }, 25);
    });

    const outcomePromise = runSmokeStep(
      {
        do: "measure",
        name: "enter-to-bubble",
        action: { do: "click", text: "Go" },
        text: "hello",
      },
      ctx,
    );
    await vi.advanceTimersByTimeAsync(25);
    const outcome = await outcomePromise;

    expect(outcome.ok).toBe(true);
    expect(outcome.timings?.["enter-to-bubble"]).toBe(25);
  });

  it("fails when expected text never appears", async () => {
    mockVisibleLayout();
    let t = 0;
    const ctx = stepCtx({
      now: () => t,
      sleep: async (ms: number) => {
        t += ms;
      },
    });

    document.body.innerHTML = `<button>Go</button>`;
    const outcome = await runSmokeStep(
      {
        do: "measure",
        name: "slow",
        action: { do: "click", text: "Go" },
        text: "hello",
        timeout: 100,
      },
      ctx,
    );

    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("text not found: hello");
  });
});

describe("lag", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("records p95 and max stall with a slow tick", async () => {
    vi.useFakeTimers();
    let t = 0;
    const ctx = stepCtx({ now: () => t });

    const outcomePromise = runSmokeStep(
      { do: "lag", name: "typing-10-streams", ms: 80 },
      ctx,
    );

    while (vi.getTimerCount() > 0) {
      await vi.advanceTimersByTimeAsync(20);
      t += 20;
    }
    const outcome = await outcomePromise;

    expect(outcome.ok).toBe(true);
    expect(outcome.timings?.["typing-10-streams.p95"]).toBe(4);
    expect(outcome.timings?.["typing-10-streams.max"]).toBe(4);
  });
});

describe("press", () => {
  it("fails when its selector matches nothing visible", async () => {
    const keydown = vi.fn();
    document.body.innerHTML = `<textarea></textarea>`;
    document.addEventListener("keydown", keydown);
    const outcome = await runSmokeStep(
      { do: "press", key: "Enter", selector: "#missing" },
      {
        launchedAtMs: 0,
        now: () => 0,
        sleep: async () => undefined,
        invoke: vi.fn(),
      },
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toContain("#missing");
    expect(keydown).not.toHaveBeenCalled();
  });
});

// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { getCurrentWindow } from "@tauri-apps/api/window";
import {
  ensureSmokeMessageListener,
  resetSmokeMessageLog,
  runSmokeStep,
} from "./steps";

vi.mock("@tauri-apps/api/window", () => {
  const main = { hide: vi.fn(), show: vi.fn() };
  return { getCurrentWindow: () => main };
});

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

describe("window visibility", () => {
  it("hides and shows the current window without quitting or reloading", async () => {
    const ctx = stepCtx();
    const main = getCurrentWindow();
    expect(await runSmokeStep({ do: "windowHide" }, ctx)).toEqual({ ok: true, ms: 0 });
    expect(main.hide).toHaveBeenCalledOnce();
    expect(main.show).not.toHaveBeenCalled();
    expect(await runSmokeStep({ do: "windowShow" }, ctx)).toEqual({ ok: true, ms: 0 });
    expect(main.show).toHaveBeenCalledOnce();
  });

  it("reports a failed window operation", async () => {
    vi.mocked(getCurrentWindow().show).mockRejectedValueOnce(new Error("show denied"));
    expect(await runSmokeStep({ do: "windowShow" }, stepCtx())).toMatchObject({
      ok: false, error: "show denied",
    });
  });
});

describe("paste", () => {
  afterEach(() => {
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("focuses the first textarea and pastes repeated plain text with a bubbling, cancelable event", async () => {
    document.body.innerHTML = `<input /><textarea>before </textarea>`;
    const target = document.querySelector("textarea")!;
    const pasted = vi.fn((event: ClipboardEvent) => {
      expect(document.activeElement).toBe(target);
      expect(event.clipboardData?.getData("text/plain")).toBe("line\nline\n");
      expect(event.bubbles).toBe(true);
      expect(event.cancelable).toBe(true);
    });
    document.body.addEventListener("paste", pasted, { once: true });
    const input = vi.fn();
    target.addEventListener("input", input);
    const result = await runSmokeStep({ do: "paste", text: "line\n", repeat: 2 }, stepCtx());
    expect(result.ok).toBe(true);
    expect(pasted).toHaveBeenCalledOnce();
    expect(target.value).toBe("before line\nline\n");
    expect(input).toHaveBeenCalledOnce();
  });

  it("uses a selector and leaves insertion to a handler that prevents default", async () => {
    mockVisibleLayout();
    document.body.innerHTML = `<textarea></textarea><textarea id="prompt">before</textarea>`;
    const target = document.querySelector<HTMLTextAreaElement>("#prompt")!;
    target.addEventListener("paste", (event) => {
      event.preventDefault();
      target.value = `handled ${event.clipboardData?.getData("text/plain")}`;
    });
    expect(await runSmokeStep({ do: "paste", text: "text", selector: "#prompt" }, stepCtx()))
      .toMatchObject({ ok: true });
    expect(target.value).toBe("handled text");
    expect(document.querySelector("textarea")!.value).toBe("");
  });

  it("works as a measured action", async () => {
    mockVisibleLayout();
    document.body.innerHTML = `<textarea></textarea>`;
    document.querySelector("textarea")!.addEventListener("paste", () => {
      const ready = document.createElement("div");
      ready.textContent = "ready";
      document.body.appendChild(ready);
    });
    expect(await runSmokeStep({
      do: "measure", name: "paste-ready", text: "ready", action: { do: "paste", text: "text" },
    }, stepCtx())).toMatchObject({ ok: true, timings: { "paste-ready": 0 } });
  });

  it("fails when the paste target is missing", async () => {
    document.body.innerHTML = `<input />`;
    expect(await runSmokeStep({ do: "paste", text: "x" }, stepCtx()))
      .toMatchObject({ ok: false, error: "paste target not found" });
  });

  it("dispatches an empty clipboard payload for repeat zero", async () => {
    document.body.innerHTML = `<textarea>before</textarea>`;
    const target = document.querySelector("textarea")!;
    const pasted = vi.fn((event: ClipboardEvent) => {
      expect(event.clipboardData?.getData("text/plain")).toBe("");
    });
    target.addEventListener("paste", pasted);
    expect(await runSmokeStep({ do: "paste", text: "ignored", repeat: 0 }, stepCtx()))
      .toMatchObject({ ok: true });
    expect(pasted).toHaveBeenCalledOnce();
    expect(target.value).toBe("before");
  });
});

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

  it("counts the forced account read against the notice budget", async () => {
    mockVisibleLayout();
    const store = await import("../../features/accountHealth/model/healthStore");
    const key = "monocode.smoke.accounts";
    localStorage.setItem(key, JSON.stringify({ "claude:work": {} }));
    document.body.innerHTML = "<div>Ready</div>";
    let now = 0;
    vi.spyOn(store, "recheckHealth").mockImplementationOnce(async () => {
      now += 1500;
      return [];
    });
    try {
      const result = await runSmokeStep({
        do: "measure", name: "notice", text: "Ready", timeout: 1000,
        action: { do: "healthCheck", harness: "claude", accountId: "work", signedOut: true },
      }, stepCtx({ now: () => now }));
      expect(result).toMatchObject({ ok: false, ms: 1500, error: "notice took 1500 ms (budget 1000 ms)" });
    } finally {
      localStorage.removeItem(key);
      localStorage.removeItem("monocode.accountHealth.v1");
    }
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
    expect(outcome.error).toBe("not found: hello");
  });
});

describe("measure gone", () => {
  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
  });

  it("times a selector disappearing after a click", async () => {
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
    document.body.innerHTML = `<button aria-label="Stop">x</button>`;
    const stop = document.querySelector("button")!;
    stop.addEventListener("click", () => {
      setTimeout(() => stop.remove(), 40);
    });

    const pending = runSmokeStep(
      {
        do: "measure",
        name: "stop-to-idle",
        action: { do: "click", selector: 'button[aria-label="Stop"]' },
        selector: 'button[aria-label="Stop"]',
        gone: true,
      },
      ctx,
    );
    await vi.advanceTimersByTimeAsync(40);
    const outcome = await pending;

    expect(outcome.ok).toBe(true);
    expect(outcome.timings?.["stop-to-idle"]).toBe(40);
  });

  it("fails when the target stays", async () => {
    mockVisibleLayout();
    const ctx = stepCtx();
    document.body.innerHTML = `<button aria-label="Stop">x</button>`;
    const outcome = await runSmokeStep(
      {
        do: "measure",
        name: "stuck",
        action: { do: "click", selector: "button" },
        selector: "button",
        gone: true,
        timeout: 100,
      },
      ctx,
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("still shown: selector button");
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

describe("message targets", () => {
  const realCtx = () => ({
    launchedAtMs: 0,
    now: () => performance.now(),
    sleep: (ms: number) =>
      new Promise<void>((resolve) => setTimeout(resolve, ms)),
    invoke: vi.fn(),
  });

  async function postAndDeliver(data: unknown): Promise<void> {
    ensureSmokeMessageListener();
    const delivered = new Promise<void>((resolve) => {
      window.addEventListener("message", () => resolve(), { once: true });
    });
    window.postMessage(data, "*");
    await delivered;
  }

  afterEach(() => {
    vi.useRealTimers();
    document.body.innerHTML = "";
    vi.restoreAllMocks();
    resetSmokeMessageLog();
  });

  it("waitFor passes after window.postMessage and matches earlier or JSON messages", async () => {
    const pending = runSmokeStep(
      { do: "waitFor", message: "smoke:ok", timeout: 500 },
      realCtx(),
    );
    window.postMessage("smoke:ok", "*");
    expect(await pending).toMatchObject({ ok: true });

    resetSmokeMessageLog();
    await postAndDeliver("frame status: smoke:early");
    expect(
      await runSmokeStep(
        { do: "expect", message: "smoke:early", timeout: 100 },
        stepCtx(),
      ),
    ).toMatchObject({ ok: true });

    resetSmokeMessageLog();
    await postAndDeliver({ smoke: "json-ok", n: 1 });
    expect(
      await runSmokeStep(
        { do: "waitFor", message: '"smoke":"json-ok"', timeout: 100 },
        stepCtx(),
      ),
    ).toMatchObject({ ok: true });
  });

  it("waitFor fails on timeout when no matching message arrives", async () => {
    resetSmokeMessageLog();
    await postAndDeliver("smoke:other");
    const outcome = await runSmokeStep(
      { do: "waitFor", message: "smoke:ok", timeout: 100 },
      stepCtx(),
    );
    expect(outcome.ok).toBe(false);
    expect(outcome.error).toBe("not found: message smoke:ok");
  });

  it("measure ignores a message from before the action and passes on one posted by the action", async () => {
    mockVisibleLayout();
    resetSmokeMessageLog();
    await postAndDeliver("smoke:painted");

    document.body.innerHTML = `<button>Run</button>`;
    const missed = await runSmokeStep(
      {
        do: "measure",
        name: "preview-paint",
        message: "smoke:painted",
        action: { do: "click", text: "Run" },
        timeout: 60,
      },
      realCtx(),
    );
    expect(missed.ok).toBe(false);
    expect(missed.error).toBe("not found: message smoke:painted");

    document.querySelector("button")!.addEventListener("click", () => {
      setTimeout(() => {
        window.postMessage("smoke:painted", "*");
      }, 15);
    });
    const hit = await runSmokeStep(
      {
        do: "measure",
        name: "preview-paint",
        message: "smoke:painted",
        action: { do: "click", text: "Run" },
        timeout: 500,
      },
      realCtx(),
    );
    expect(hit.ok).toBe(true);
    expect(hit.timings?.["preview-paint"]).toBeGreaterThanOrEqual(10);
  });

  it("expectNot passes when absent, fails when logged, and drops oldest past 500 entries", async () => {
    resetSmokeMessageLog();
    await postAndDeliver("smoke:ok");
    expect(
      await runSmokeStep(
        { do: "expectNot", message: "smoke:bad", timeout: 100 },
        stepCtx(),
      ),
    ).toMatchObject({ ok: true });

    await postAndDeliver("smoke:bad:boom");
    const present = await runSmokeStep(
      { do: "expectNot", message: "smoke:bad", timeout: 100 },
      stepCtx(),
    );
    expect(present.ok).toBe(false);
    expect(present.error).toBe("still shown: message smoke:bad");

    for (let i = 0; i < 500; i += 1) {
      window.dispatchEvent(new MessageEvent("message", { data: "smoke:fill" }));
    }
    expect(
      await runSmokeStep(
        { do: "expectNot", message: "smoke:bad", timeout: 50 },
        stepCtx(),
      ),
    ).toMatchObject({ ok: true });
  });
});

describe("scroll", () => {
  afterEach(() => {
    document.body.innerHTML = "";
  });

  it("scrolls the selector's scrolling ancestor to the top and fires scroll", async () => {
    document.body.innerHTML =
      '<div id="s" style="overflow-y: auto"><div data-inner>x</div></div>';
    const scroller = document.getElementById("s")!;
    scroller.scrollTop = 500;
    const seen = vi.fn();
    const wheel = vi.fn((event: WheelEvent) => event.deltaY);
    scroller.addEventListener("scroll", seen);
    scroller.addEventListener("wheel", wheel);
    const result = await runSmokeStep(
      { do: "scroll", selector: "[data-inner]", to: "top" },
      stepCtx(),
    );
    expect(result.ok).toBe(true);
    expect(scroller.scrollTop).toBe(0);
    expect(seen).toHaveBeenCalled();
    expect(wheel.mock.results[0]?.value).toBeLessThan(0);
  });

  it("fails when nothing matches", async () => {
    const result = await runSmokeStep(
      { do: "scroll", selector: "[data-missing]", to: "top" },
      stepCtx(),
    );
    expect(result.ok).toBe(false);
  });
});

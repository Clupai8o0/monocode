import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  runSmokeScript,
  SMOKE_RESUME_KEY,
  SMOKE_SEEDED_KEY,
  type SmokeRunnerDeps,
} from "./runner";

function storage(): Storage {
  const map = new Map<string, string>();
  return {
    get length() {
      return map.size;
    },
    clear() {
      map.clear();
    },
    getItem(key: string) {
      return map.get(key) ?? null;
    },
    key(index: number) {
      return [...map.keys()][index] ?? null;
    },
    removeItem(key: string) {
      map.delete(key);
    },
    setItem(key: string, value: string) {
      map.set(key, value);
    },
  };
}

describe("runSmokeScript", () => {
  let session: Storage;
  let local: Storage;
  let reload: ReturnType<typeof vi.fn>;
  let invoke: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    session = storage();
    local = storage();
    reload = vi.fn();
    invoke = vi.fn(async (command: string) => {
      if (command === "smoke_snapshot") return "/tmp/out/01-start.png";
      if (command === "smoke_rss") return 1000;
      return undefined;
    });
  });

  function deps(overrides: Partial<SmokeRunnerDeps> = {}): SmokeRunnerDeps {
    return {
      invoke,
      now: () => 5000,
      sleep: async () => undefined,
      reload,
      sessionStorage: session,
      localStorage: local,
      hasSeeded: () => session.getItem(SMOKE_SEEDED_KEY) === "1",
      markSeeded: () => session.setItem(SMOKE_SEEDED_KEY, "1"),
      ...overrides,
    };
  }

  it("seeds localStorage then reloads once", async () => {
    await runSmokeScript(
      {
        launchedAtMs: 1,
        script: {
          name: "seeded",
          steps: [{ do: "quit" }],
          seed: { localStorage: { demo: "1" } },
        },
      },
      deps(),
    );
    expect(local.getItem("demo")).toBe("1");
    expect(session.getItem(SMOKE_SEEDED_KEY)).toBe("1");
    expect(reload).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith("smoke_exit", expect.anything());
  });

  it("saves like a real quit before exiting when quit has save", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    const saveForQuit = vi.fn(async () => true);
    await runSmokeScript(
      {
        launchedAtMs: 1,
        script: { name: "q", steps: [{ do: "quit", save: true }] },
      },
      deps({ saveForQuit }),
    );
    expect(saveForQuit).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 0 });
  });

  it("fails the run when the quit save fails", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    await runSmokeScript(
      {
        launchedAtMs: 1,
        script: { name: "q", steps: [{ do: "quit", save: true }] },
      },
      deps({ saveForQuit: async () => false }),
    );
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 1 });
  });

  it("runs steps after the seed flag is set", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    await runSmokeScript(
      {
        launchedAtMs: 1000,
        script: {
          name: "hello",
          steps: [
            { do: "mark", name: "ready" },
            { do: "rss", name: "idle" },
            { do: "quit" },
          ],
        },
      },
      deps(),
    );
    expect(reload).not.toHaveBeenCalled();
    expect(invoke).toHaveBeenCalledWith(
      "smoke_write",
      expect.objectContaining({ name: "result.json" }),
    );
    const payload = invoke.mock.calls.find(
      ([cmd]) => cmd === "smoke_write",
    )?.[1]?.contents as string;
    const result = JSON.parse(payload);
    expect(result.marks.ready).toBe(4000);
    expect(result.rss.idle).toBe(1000);
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 0 });
  });

  it("reloads mid-script, then resumes after the reload step with its results", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    const config = {
      launchedAtMs: 1000,
      script: {
        name: "reloading",
        steps: [
          { do: "mark", name: "before" },
          { do: "reload" },
          { do: "mark", name: "after" },
          { do: "quit" },
        ],
      },
    };
    await runSmokeScript(config, deps({ uiReadyAt: async () => 2000 }));
    expect(reload).toHaveBeenCalledTimes(1);
    expect(invoke).not.toHaveBeenCalledWith("smoke_exit", expect.anything());
    expect(session.getItem(SMOKE_RESUME_KEY)).not.toBeNull();

    await runSmokeScript(
      config,
      deps({ now: () => 7000, uiReadyAt: async () => 6500 }),
    );
    expect(session.getItem(SMOKE_RESUME_KEY)).toBeNull();
    const payload = invoke.mock.calls.find(
      ([cmd]) => cmd === "smoke_write",
    )?.[1]?.contents as string;
    const result = JSON.parse(payload);
    expect(result.steps.map((s: { i: number }) => s.i)).toEqual([0, 1, 2, 3]);
    expect(result.marks).toMatchObject({
      "ui-ready": 1000,
      before: 4000,
      "reload-1-ui-ready": 1500,
      after: 6000,
    });
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 0 });
  });

  it("keeps the steps before a reload when the app is not ready after it", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    const config = {
      launchedAtMs: 1000,
      script: {
        name: "reload-stuck",
        steps: [
          { do: "mark", name: "before" },
          { do: "reload" },
          { do: "quit" },
        ],
      },
    };
    await runSmokeScript(config, deps({ uiReadyAt: async () => 2000 }));
    await runSmokeScript(config, deps({ uiReadyAt: async () => null }));
    const payload = invoke.mock.calls.find(
      ([cmd]) => cmd === "smoke_write",
    )?.[1]?.contents as string;
    const result = JSON.parse(payload);
    expect(result.ok).toBe(false);
    expect(result.marks).toMatchObject({ before: expect.any(Number) });
    expect(result.steps.at(-1)).toMatchObject({
      i: 1,
      do: "reload",
      ok: false,
      error: "the app never signalled monocode:ui-ready",
    });
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 1 });
  });

  it("writes a failed result and exits when the script is invalid", async () => {
    await runSmokeScript(
      { launchedAtMs: 1, script: { name: "bad", steps: [{ do: "typo" }] } },
      deps(),
    );
    const payload = invoke.mock.calls.find(
      ([cmd]) => cmd === "smoke_write",
    )?.[1]?.contents as string;
    expect(JSON.parse(payload).ok).toBe(false);
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 1 });
  });

  it("marks ui-ready and fails when the app never becomes ready", async () => {
    session.setItem(SMOKE_SEEDED_KEY, "1");
    const script = { name: "ready", steps: [{ do: "quit" }] };
    await runSmokeScript(
      { launchedAtMs: 1000, script },
      deps({ uiReadyAt: async () => 2500 }),
    );
    const first = invoke.mock.calls.find(([cmd]) => cmd === "smoke_write")?.[1]
      ?.contents as string;
    expect(JSON.parse(first).marks["ui-ready"]).toBe(1500);
    invoke.mockClear();
    await runSmokeScript(
      { launchedAtMs: 1000, script },
      deps({ uiReadyAt: async () => null }),
    );
    expect(invoke).toHaveBeenCalledWith("smoke_exit", { code: 1 });
  });
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  runSmokeScript,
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
});

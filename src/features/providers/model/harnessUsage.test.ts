// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { RATE_LIMIT_MIN_REFETCH_MS } from "./rateLimits";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("../../../integrations/harness/core/child", () => ({
  execChild: vi.fn(),
  resolveAntigravityBinary: vi.fn(async () => ({ path: "/fake/agy" })),
  resolveGrokBinary: vi.fn(async () => ({ path: "/fake/grok" })),
}));
vi.mock("../../../platform/tauri/fs", () => ({
  homeDir: async () => "/fake/home",
}));

// Real `agy -p /quota --output-format json` fixture.
const AGY_QUOTA =
  '{"conversation_id":"","status":"SUCCESS","response":"...","command":{"name":"usage","data":{"description":"...","groups":[{"name":"Gemini Models","description":"...","buckets":[{"id":"gemini-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0.229,"reset_time":"2026-12-13T03:58:47Z"},{"id":"gemini-5h","name":"Five Hour Limit Remaining","window":"5h","remaining_fraction":0.9995,"reset_time":"2026-12-10T06:19:38Z"}]},{"name":"Claude and GPT models","buckets":[{"id":"3p-weekly","name":"Weekly Limit Remaining","window":"weekly","remaining_fraction":0,"reset_time":"2026-12-10T04:44:24Z"},{"id":"3p-5h","name":"Five Hour Limit Remaining","window":"5h","disabled":true,"remaining_fraction":1}]}]}}}';
const OPENROUTER = JSON.stringify({
  data: { limit: 20, usage: 7.6, limit_remaining: 12.4 },
});
let usage: typeof import("./harnessUsage");

beforeEach(async () => {
  vi.resetModules();
  vi.clearAllMocks();
  localStorage.clear();
  usage = await import("./harnessUsage");
});
afterEach(() => vi.useRealTimers());

describe("usage parsers", () => {
  it("parses real Antigravity groups, sorts windows and omits disabled buckets", () => {
    const parsed = usage.parseAgyQuota(AGY_QUOTA);
    expect(parsed.status).toBe("ok");
    expect(parsed.note).toBeNull();
    expect(
      parsed.pools.map(({ id, group, label }) => ({ id, group, label })),
    ).toEqual([
      { id: "gemini-5h", group: "Gemini", label: "5h" },
      { id: "gemini-weekly", group: "Gemini", label: "Weekly" },
      { id: "3p-weekly", group: "Claude and GPT", label: "Weekly" },
    ]);
    expect(parsed.pools[0].usedPercent).toBeCloseTo(0.05);
    expect(parsed.pools[1].usedPercent).toBeCloseTo(77.1);
    expect(parsed.pools[2].usedPercent).toBe(100);
    expect(parsed.pools[0].resetsAt).toBe(Date.parse("2026-12-10T06:19:38Z"));
  });

  it.each([
    "{}",
    "not json",
    "null",
    '{"command":{"data":{"groups":[null,{}]}}}',
  ])("tolerates absent quota data: %s", (body) => {
    expect(usage.parseAgyQuota(body)).toEqual({
      status: "none",
      pools: [],
      note: "No usage data",
    });
  });

  it("does not invent percentages from missing or invalid quota fields", () => {
    const groups = [
      {
        name: "Gemini Models",
        buckets: [
          { id: "missing", window: "5h" },
          { id: "string", remaining_fraction: "0.5" },
          { id: "monthly", window: "monthly", remaining_fraction: 0.5 },
        ],
      },
    ];
    expect(
      usage.parseAgyQuota(JSON.stringify({ command: { data: { groups } } }))
        .pools,
    ).toEqual([
      {
        id: "monthly",
        group: "Gemini",
        label: "Monthly",
        usedPercent: 50,
        resetsAt: null,
      },
    ]);
    expect(usage.parseAgyQuota("Error: authentication failed").status).toBe(
      "error",
    );
  });

  it("accepts Grok percentage aliases, ratios and reset formats", () => {
    const parsed = usage.parseGrokUsage(
      JSON.stringify({
        limits: [
          { used_percent: 25, name: "5h", resets_at: 1_800_000_000 },
          {
            usedPercent: 101,
            window: "weekly",
            reset_time: "2027-01-01T00:00:00Z",
          },
          { percent_used: -1, resetsAt: 1_800_000_000_000 },
          { used: 3, limit: 4 },
          { used: 3, limit: 0 },
          null,
        ],
      }),
    );
    expect(parsed.status).toBe("ok");
    expect(parsed.pools.map((pool) => pool.usedPercent)).toEqual([
      25, 100, 0, 75,
    ]);
    expect(parsed.pools.every((pool) => pool.group === "Plan")).toBe(true);
    expect(parsed.pools.slice(0, 3).map((pool) => pool.resetsAt)).toEqual([
      1_800_000_000_000,
      Date.parse("2027-01-01T00:00:00Z"),
      1_800_000_000_000,
    ]);
    expect(
      usage.parseGrokUsage('{"used":1,"limit":2}').pools[0].usedPercent,
    ).toBe(50);
  });

  it.each([
    "can't show your plan's usage here yet",
    "{}",
    "[]",
    '{"used":"1","limit":2}',
  ])("returns no data for unsupported Grok output: %s", (body) => {
    expect(usage.parseGrokUsage(body)).toEqual({
      status: "none",
      pools: [],
      note: "No usage data",
    });
  });

  it("parses OpenRouter credits and unlimited spend", () => {
    expect(usage.parseOpenRouterKey(OPENROUTER)).toEqual({
      status: "ok",
      note: "$12.40 left",
      pools: [
        {
          id: "openrouter-credits",
          group: "OpenRouter",
          label: "Credits",
          usedPercent: 38,
          resetsAt: null,
        },
      ],
    });
    expect(
      usage.parseOpenRouterKey('{"data":{"limit":null,"usage":7.6}}'),
    ).toEqual({
      status: "ok",
      pools: [],
      note: "$7.60 spent, no limit",
    });
  });

  it.each([
    "broken",
    "{}",
    '{"data":null}',
    '{"data":{"limit":20}}',
    '{"data":{"limit":0,"usage":1}}',
  ])("does not fabricate OpenRouter balances: %s", (body) => {
    expect(usage.parseOpenRouterKey(body).status).toBe("none");
  });
});

describe("usage store", () => {
  it("accepts arbitrary harness names without inheriting object properties", () => {
    expect(usage.lastHarnessLimit("constructor")).toBeNull();
    expect(usage.lastHarnessLimit("__proto__")).toBeNull();
    usage.recordHarnessLimit("__proto__", 123);
    usage.recordHarnessLimit("constructor", 456);
    expect(usage.lastHarnessLimit("__proto__")).toBe(123);
    expect(usage.lastHarnessLimit("constructor")).toBe(456);
  });

  it("deduplicates inflight reads, throttles five minutes and supports forcing", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_800_000_000_000);
    let finish!: (value: string) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<string>((resolve) => {
          finish = resolve;
        }),
    );
    usage.setHarnessUsageFetchers({ antigravity: fetcher });
    const first = usage.loadHarnessUsage("antigravity");
    const second = usage.loadHarnessUsage("antigravity", true);
    expect(usage.getHarnessUsage("antigravity").status).toBe("fetching");
    await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    finish(AGY_QUOTA);
    await Promise.all([first, second]);
    await usage.loadHarnessUsage("antigravity");
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockResolvedValue(AGY_QUOTA);
    await usage.loadHarnessUsage("antigravity", true);
    vi.advanceTimersByTime(RATE_LIMIT_MIN_REFETCH_MS);
    await usage.loadHarnessUsage("antigravity");
    expect(fetcher).toHaveBeenCalledTimes(3);
  });

  it("uses default CLI arguments and the native OpenRouter command", async () => {
    const { execChild } =
      await import("../../../integrations/harness/core/child");
    const { invoke } = await import("@tauri-apps/api/core");
    vi.mocked(execChild).mockResolvedValue(AGY_QUOTA);
    vi.mocked(invoke).mockResolvedValue(OPENROUTER);
    await usage.loadHarnessUsage("antigravity");
    await usage.loadHarnessUsage("grok");
    await usage.loadHarnessUsage("opencode");
    expect(execChild).toHaveBeenCalledWith(
      "/fake/agy",
      ["-p", "/quota", "--output-format", "json"],
      "/fake/home",
      "antigravity",
    );
    expect(execChild).toHaveBeenCalledWith(
      "/fake/grok",
      ["usage", "--json"],
      "/fake/home",
      "grok",
    );
    expect(invoke).toHaveBeenCalledWith("openrouter_key_status");
  });

  it("uses the OpenRouter smoke seed without invoking native code", async () => {
    const { invoke } = await import("@tauri-apps/api/core");
    localStorage.setItem("monocode.smoke.openrouterKey", OPENROUTER);
    await usage.loadHarnessUsage("opencode");
    expect(usage.getHarnessUsage("opencode").note).toBe("$12.40 left");
    expect(invoke).not.toHaveBeenCalled();
  });

  it("handles CLI refusal, missing key and errors, then throttles failures", async () => {
    const agy = vi.fn(async () => {
      throw new Error("quota probe failed");
    });
    usage.setHarnessUsageFetchers({
      antigravity: agy,
      grok: async () => {
        throw new Error("can't show your plan's usage here yet");
      },
      opencode: async () => {
        throw "no key";
      },
    });
    await Promise.all([
      usage.loadHarnessUsage("antigravity"),
      usage.loadHarnessUsage("grok"),
      usage.loadHarnessUsage("opencode"),
    ]);
    expect(usage.getHarnessUsage("antigravity")).toMatchObject({
      status: "error",
      note: "quota probe failed",
    });
    expect(usage.getHarnessUsage("grok")).toMatchObject({
      status: "none",
      note: "No usage data",
    });
    expect(usage.getHarnessUsage("opencode")).toMatchObject({
      status: "none",
      note: "No OpenRouter key",
    });
    await usage.loadHarnessUsage("antigravity");
    expect(agy).toHaveBeenCalledOnce();
  });

  it("persists limit times for any harness and updates usage snapshots", async () => {
    localStorage.setItem("monocode.harnessLastLimit.v1", '{"cursor":123}');
    expect(usage.lastHarnessLimit("cursor")).toBe(123);
    usage.recordHarnessLimit("antigravity", 456);
    usage.recordHarnessLimit("custom", 789);
    expect(usage.getHarnessUsage("antigravity").lastLimitAt).toBe(456);
    vi.resetModules();
    const reloaded = await import("./harnessUsage");
    expect(reloaded.lastHarnessLimit("custom")).toBe(789);
    expect(reloaded.getHarnessUsage("antigravity").lastLimitAt).toBe(456);
    expect(reloaded.lastHarnessLimit("missing")).toBeNull();
  });

  it("selects Antigravity model groups and waits until every exhausted window resets", async () => {
    const groups = [
      {
        name: "Gemini Models",
        buckets: [{ id: "gemini", window: "5h", remaining_fraction: 0.5 }],
      },
      {
        name: "Claude and GPT models",
        buckets: [
          {
            id: "3p-5h",
            window: "5h",
            remaining_fraction: 0,
            reset_time: 1_800_000_100_000,
          },
          {
            id: "3p-weekly",
            window: "weekly",
            remaining_fraction: 0,
            reset_time: 1_800_000_200_000,
          },
        ],
      },
    ];
    usage.setHarnessUsageFetchers({
      antigravity: async () =>
        JSON.stringify({ command: { data: { groups } } }),
    });
    await usage.loadHarnessUsage("antigravity");
    expect(
      usage.harnessUsageQuotaUntil("antigravity", 1_800_000_000_000),
    ).toBeUndefined();
    for (const model of ["claude-opus", "gpt-6"]) {
      expect(
        usage.harnessUsageQuotaUntil("antigravity", 1_800_000_000_000, model),
      ).toBe(1_800_000_200_000);
    }
    expect(
      usage.harnessUsageQuotaUntil(
        "antigravity",
        1_800_000_000_000,
        "gemini-4",
      ),
    ).toBeUndefined();
    groups[0].buckets[0].remaining_fraction = 0;
    await usage.loadHarnessUsage("antigravity", true);
    // Gemini's reset is unknown; the harness is back when Claude and GPT is.
    expect(
      usage.harnessUsageQuotaUntil("antigravity", 1_800_000_000_000),
    ).toBe(1_800_000_200_000);
  });

  it("checks Grok and OpenRouter exhaustion without fetching", async () => {
    usage.setHarnessUsageFetchers({
      grok: async () => '{"used":10,"limit":10,"resetsAt":1800000100000}',
      opencode: async () =>
        '{"data":{"limit":1,"usage":2,"limit_remaining":0}}',
    });
    expect(usage.harnessUsageQuotaUntil("grok")).toBeUndefined();
    await Promise.all([
      usage.loadHarnessUsage("grok"),
      usage.loadHarnessUsage("opencode"),
    ]);
    expect(usage.harnessUsageQuotaUntil("grok", 1_800_000_000_000)).toBe(
      1_800_000_100_000,
    );
    expect(
      usage.harnessUsageQuotaUntil("opencode", 1_800_000_000_000),
    ).toBeNull();
    expect(usage.harnessUsageQuotaUntil("cursor")).toBeUndefined();
  });
});

describe("slot 11c: agy CLI path", () => {
  it("uses the agy CLI beside the ACP server", async () => {
    const { agyCliPath } = await import("./harnessUsage");
    expect(agyCliPath("/Users/x/.local/bin/agy_acp_server.par")).toBe("/Users/x/.local/bin/agy");
    expect(agyCliPath("agy_acp_server.par")).toBe("agy");
    expect(agyCliPath("/Users/x/.local/bin/agy")).toBe("/Users/x/.local/bin/agy");
    expect(agyCliPath("agy")).toBe("agy");
  });
});

describe("OpenRouter credits from limit_remaining", () => {
  it("counts a recurring limit by what is left, not lifetime usage", () => {
    const parsed = usage.parseOpenRouterKey(
      '{"data":{"limit":10,"usage":25,"limit_remaining":5}}',
    );
    expect(parsed.pools[0].usedPercent).toBe(50);
  });
});

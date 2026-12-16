import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  execChild: vi.fn<(...args: unknown[]) => Promise<string>>(),
  killChild: vi.fn(async () => undefined),
  resolveGrokBinary: vi.fn(async () => ({ path: "/fake/grok" })),
  spawnChild: vi.fn<(...args: unknown[]) => Promise<void>>(async () => {
    throw new Error("ACP unavailable");
  }),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  writeChild: vi.fn(async () => undefined),
}));

vi.mock("../../../../platform/tauri/fs", () => ({ homeDir: async () => "/home/test" }));
vi.mock("../../../../features/sessions/model/models", () => ({ setHarnessModels: vi.fn() }));
vi.mock("../../core/child", () => mocks);

import { discoverGrokModels } from "./grokCatalog";

// Real `grok models` output (Grok Build 1.0.77, 16 Dec 2026).
const GROK_MODELS = `You are logged in with grok.com.

Default model: grok-4.7

Available models:
  * grok-4.7 (default)
  - grok-4.7-build-fast
  - grok-4.6
  - grok-4.5
`;

describe("discoverGrokModels", () => {
  beforeEach(() => {
    vi.spyOn(console, "debug").mockImplementation(() => undefined);
    mocks.execChild.mockReset();
  });

  it("reads the live list from `grok models` when ACP fails", async () => {
    mocks.execChild.mockResolvedValue(GROK_MODELS);
    const ids = (await discoverGrokModels("/p")).map((model) => model.nativeId);
    expect(ids.slice(0, 2)).toEqual(["grok-4.7", "grok-4.7-build-fast"]);
  });

  it("reports an error instead of a built-in stale list when the harness gives none", async () => {
    mocks.execChild.mockRejectedValue(new Error("grok: not logged in"));
    await expect(discoverGrokModels("/p")).rejects.toThrow(/grok/i);
  });
});

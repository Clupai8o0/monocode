import { invoke } from "@tauri-apps/api/core";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { startSmokeDriverIfEnabled } from "./driver";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(),
}));

describe("startSmokeDriverIfEnabled", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => undefined);
  });

  it("is a no-op when smoke_config returns null", async () => {
    vi.mocked(invoke).mockResolvedValue(null);
    await startSmokeDriverIfEnabled();
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("smoke_config");
  });

  it("warns once when smoke_config rejects", async () => {
    vi.mocked(invoke).mockRejectedValue(new Error("unknown command"));
    await startSmokeDriverIfEnabled();
    expect(console.warn).toHaveBeenCalledTimes(1);
  });
});

import { beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import {
  LOCAL_ENGINE_MACHINE_ID,
  localEngineStatus,
  restartLocalEngine,
} from "./localEngine";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

beforeEach(() => {
  vi.mocked(invoke).mockReset();
});

it("reads valid local engine status replies across lifecycle states", async () => {
  expect(LOCAL_ENGINE_MACHINE_ID).toBe("local-engine");

  vi.mocked(invoke).mockResolvedValueOnce({
    state: "running",
    port: 3775,
    machineId: LOCAL_ENGINE_MACHINE_ID,
  });
  await expect(localEngineStatus()).resolves.toEqual({
    state: "running",
    port: 3775,
    machineId: "local-engine",
  });
  expect(invoke).toHaveBeenLastCalledWith("local_engine_status");

  vi.mocked(invoke).mockResolvedValueOnce({
    state: "failed",
    port: null,
    error: "Node.js 22.13 or newer is required",
    machineId: LOCAL_ENGINE_MACHINE_ID,
  });
  await expect(localEngineStatus()).resolves.toEqual({
    state: "failed",
    error: "Node.js 22.13 or newer is required",
    machineId: "local-engine",
  });

  vi.mocked(invoke).mockResolvedValueOnce({
    state: "off",
    machineId: LOCAL_ENGINE_MACHINE_ID,
  });
  await expect(localEngineStatus()).resolves.toEqual({
    state: "off",
    machineId: "local-engine",
  });
});

it("invokes local_engine_restart and validates the reply shape", async () => {
  vi.mocked(invoke).mockResolvedValueOnce({
    state: "running",
    port: 41234,
    machineId: LOCAL_ENGINE_MACHINE_ID,
  });
  await expect(restartLocalEngine()).resolves.toEqual({
    state: "running",
    port: 41234,
    machineId: "local-engine",
  });
  expect(invoke).toHaveBeenCalledWith("local_engine_restart");
});

it("rejects malformed local engine replies", async () => {
  const invalidReplies: unknown[] = [
    null,
    "running",
    [],
    { state: "unknown", machineId: "local-engine" },
    { state: "running", port: 3775, machineId: "" },
    { state: "running", port: 0, machineId: "local-engine" },
    { state: "running", port: 70000, machineId: "local-engine" },
    { state: "running", port: "3775", machineId: "local-engine" },
    { state: "failed", error: 42, machineId: "local-engine" },
  ];

  for (const bad of invalidReplies) {
    vi.mocked(invoke).mockResolvedValueOnce(bad);
    await expect(localEngineStatus()).rejects.toThrow(/Invalid local engine/);

    vi.mocked(invoke).mockResolvedValueOnce(bad);
    await expect(restartLocalEngine()).rejects.toThrow(/Invalid local engine/);
  }
});

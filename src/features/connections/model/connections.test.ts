// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useRemoteProjectSessions } from "./connections";
import { rememberRemoteProject } from "./remoteProjects";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("./machineLink", () => ({
  holdMachineLink: () => ({
    link: {
      state: () => ({ online: true }),
      onListChange: () => () => {},
      onState: () => () => {},
    },
    release: () => {},
  }),
}));

let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.mocked(invoke).mockReset();
  root = createRoot(document.createElement("div"));
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("keeps folder pruning pending until the first machine list succeeds", async () => {
  vi.resetModules();
  const { useLocalEngineSessions } = await import("./localEngineSessions");
  vi.mocked(invoke).mockRejectedValueOnce(new Error("unavailable")).mockResolvedValue([]);
  let pending: boolean | undefined;
  function Probe() {
    pending = useLocalEngineSessions("/repo", true).pending;
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  expect(pending).toBe(true);
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(pending).toBe(false);
});

it("retries a failed list read without another watch event or reconnect", async () => {
  const { key } = rememberRemoteProject("env", { id: "project", name: "repo", cwd: "/repo" });
  let reads = 0;
  vi.mocked(invoke).mockImplementation(async (command, input) => {
    if (command === "remote_machines") return [{ id: "remote", environmentId: "env" }];
    if ((input as { method: string }).method !== "sessions.list") throw new Error("Unexpected request");
    if (++reads === 1) throw new Error("Temporary error");
    return [{ id: "new" }];
  });
  let list: ReturnType<typeof useRemoteProjectSessions>;
  function Probe() {
    list = useRemoteProjectSessions(key);
    return null;
  }
  await act(async () => root.render(createElement(Probe)));
  expect(list!.loaded).toBe(false);
  await act(async () => { await vi.advanceTimersByTimeAsync(2_000); });
  expect(list!).toMatchObject({ loaded: true, sessions: [{ id: "new" }] });
  await act(async () => { await vi.advanceTimersByTimeAsync(60_000); });
  expect(reads).toBe(2);
});

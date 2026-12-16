// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { useCliEngineProjects } from "./cliProjects";
import { remoteRequest, useRemoteMachines } from "./connections";
import { LOCAL_ENGINE_MACHINE_ID } from "./localEngine";
import { holdMachineLink, type LinkState } from "./machineLink";
import type { HostProject, RemoteMachine } from "./protocol";
import { loadRecents } from "../../projects/model/recents";

vi.mock("./connections", () => ({
  remoteRequest: vi.fn(),
  useRemoteMachines: vi.fn(),
}));
vi.mock("./machineLink", () => ({ holdMachineLink: vi.fn() }));

const machine: RemoteMachine = {
  id: LOCAL_ENGINE_MACHINE_ID,
  name: "This Mac",
  endpoint: "http://localhost",
  environmentId: "local-env",
};
const project: HostProject = {
  id: "p1", name: "demo", cwd: "/code/demo", origin: "cli",
};
let root: Root;
let container: HTMLDivElement;
let listChanged: () => void;
let stateChanged: (state: LinkState) => void;
const unlist = vi.fn();
const unstate = vi.fn();
const release = vi.fn();

function Probe({ onAdd }: { onAdd: () => void }) {
  useCliEngineProjects(onAdd);
  return null;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  vi.mocked(useRemoteMachines).mockReturnValue({ machines: [machine], loaded: true });
  vi.mocked(remoteRequest).mockResolvedValue([]);
  vi.mocked(holdMachineLink).mockReturnValue({
    link: {
      state: () => ({ online: false, legacy: false }),
      onListChange: (cb: () => void) => { listChanged = cb; return unlist; },
      onState: (cb: (state: LinkState) => void) => { stateChanged = cb; return unstate; },
    } as unknown as ReturnType<typeof holdMachineLink>["link"],
    release,
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it("loads initially and adds each new CLI project once on list changes", async () => {
  const onAdd = vi.fn();
  await act(async () => root.render(createElement(Probe, { onAdd })));
  expect(useRemoteMachines).toHaveBeenCalledWith(true);
  expect(holdMachineLink).toHaveBeenCalledWith(machine.id);
  expect(remoteRequest).toHaveBeenCalledWith(machine.id, "projects.list", {});
  vi.mocked(remoteRequest).mockResolvedValue([project]);
  await act(async () => listChanged());
  await act(async () => listChanged());
  // One rail entry, as the local folder (bug 5), added once.
  expect(onAdd).toHaveBeenCalledTimes(1);
  expect(loadRecents().map((recent) => recent.path)).toEqual([project.cwd]);
});

it("reads again when coming online, using the latest callback without resubscribing", async () => {
  const first = vi.fn();
  const latest = vi.fn();
  await act(async () => root.render(createElement(Probe, { onAdd: first })));
  await act(async () => root.render(createElement(Probe, { onAdd: latest })));
  vi.mocked(remoteRequest).mockResolvedValue([project]);
  await act(async () => stateChanged({ online: true, legacy: false }));
  await act(async () => stateChanged({ online: true, legacy: false }));
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  expect(first).not.toHaveBeenCalled();
  expect(latest).toHaveBeenCalledTimes(1);
  expect(holdMachineLink).toHaveBeenCalledTimes(1);
});

it("coalesces changes during a read and retries even if that read fails", async () => {
  let fail!: (reason: Error) => void;
  vi.mocked(remoteRequest).mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
  const onAdd = vi.fn();
  await act(async () => root.render(createElement(Probe, { onAdd })));
  await act(async () => { listChanged(); listChanged(); });
  expect(remoteRequest).toHaveBeenCalledTimes(1);
  vi.mocked(remoteRequest).mockResolvedValue([project]);
  await act(async () => fail(new Error("offline")));
  expect(remoteRequest).toHaveBeenCalledTimes(2);
  expect(onAdd).toHaveBeenCalledTimes(1);
});

it("releases its listeners and ignores a reply after unmount", async () => {
  let finish!: (projects: HostProject[]) => void;
  vi.mocked(remoteRequest).mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
  const onAdd = vi.fn();
  await act(async () => root.render(createElement(Probe, { onAdd })));
  act(() => root.unmount());
  root = createRoot(container);
  await act(async () => finish([project]));
  expect(onAdd).not.toHaveBeenCalled();
  expect(unlist).toHaveBeenCalledTimes(1);
  expect(unstate).toHaveBeenCalledTimes(1);
  expect(release).toHaveBeenCalledTimes(1);
});

it("ignores other machines", async () => {
  vi.mocked(useRemoteMachines).mockReturnValue({
    machines: [{ ...machine, id: "other" }], loaded: true,
  });
  await act(async () => root.render(createElement(Probe, { onAdd: vi.fn() })));
  expect(holdMachineLink).not.toHaveBeenCalled();
  expect(remoteRequest).not.toHaveBeenCalled();
});

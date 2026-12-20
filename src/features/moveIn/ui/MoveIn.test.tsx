// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { MoveInOffer, MoveInPanel } from "./MoveIn";

const status = vi.fn();
const importData = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: async (command: string) => {
    if (command === "move_in_status") return status();
    if (command === "move_in_read_local_storage") return [];
    if (command === "move_in_import" || command === "move_in_preview") {
      const dryRun = command === "move_in_preview";
      if (!dryRun) await importData();
      return { counts: {}, parked: [], skipped: [], dryRun, oldAppRunning: dryRun };
    }
    throw new Error(command);
  },
}));

let root: Root;
let container: HTMLElement;
const running = { sourceFound: true, targetHasData: true, oldAppRunning: true };
const quit = "Quit the old MonoCode to start. This updates by itself.";
const done = "Everything is here. Use this app from now on; the old one keeps its own copy.";

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  localStorage.clear();
  status.mockReset().mockReturnValue(running);
  importData.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function button(label: string) {
  return [...document.body.querySelectorAll("button")].find((b) => b.textContent === label)!;
}

async function tick(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

it.each([
  ["Bring it over", MoveInOffer, "Done"],
  ["Import", MoveInPanel, "Reload to see it"],
] as const)("waits for quit before %s", async (label, View, reload) => {
  const onReload = vi.fn();
  await act(async () => root.render(<View onReload={onReload} />));
  expect(document.body.textContent).toContain(quit);
  expect(button(label).disabled).toBe(true);
  if (View === MoveInPanel) {
    await act(async () => button("Preview").click());
    expect(document.body.textContent).toContain("Would bring over");
    expect(document.body.textContent).not.toContain(done);
    expect(button(label).disabled).toBe(true);
  }
  await tick(1999);
  expect(status).toHaveBeenCalledTimes(1);
  await tick(1);
  expect(status).toHaveBeenCalledTimes(2);
  status.mockReturnValue({ ...running, oldAppRunning: false });
  await tick(2000);
  expect(button(label).disabled).toBe(false);
  expect(document.body.textContent).not.toContain(quit);
  await tick(4000);
  expect(status).toHaveBeenCalledTimes(3);
  await act(async () => button(label).click());
  expect(document.body.querySelector("table")?.previousElementSibling?.textContent).toBe(done);
  await act(async () => button(reload).click());
  expect(onReload).toHaveBeenCalledOnce();
});

it("stops polling when the offer closes", async () => {
  await act(async () => root.render(<MoveInOffer onReload={vi.fn()} />));
  await act(async () => button("Not now").click());
  await tick(4000);
  expect(status).toHaveBeenCalledOnce();
});

it("resumes checks if preview finds the old app open again, until Settings closes", async () => {
  status.mockReturnValueOnce({ ...running, oldAppRunning: false });
  await act(async () => root.render(<MoveInPanel onReload={vi.fn()} />));
  expect(button("Import").disabled).toBe(false);
  await act(async () => button("Preview").click());
  expect(button("Import").disabled).toBe(true);
  expect(document.body.textContent).toContain(quit);
  await act(async () => root.render(null));
  const calls = status.mock.calls.length;
  await tick(4000);
  expect(status).toHaveBeenCalledTimes(calls);
});

it("recovers from an import refused after the last check without stale warnings", async () => {
  const stopped = { ...running, oldAppRunning: false };
  status.mockReturnValueOnce(stopped);
  importData.mockRejectedValueOnce("Quit the old MonoCode first, then try again.");
  await act(async () => root.render(<MoveInOffer onReload={vi.fn()} />));
  await act(async () => button("Bring it over").click());
  expect(button("Bring it over").disabled).toBe(true);
  expect(document.body.textContent).toContain(quit);
  status.mockReturnValue(stopped);
  await tick(2000);
  expect(button("Bring it over").disabled).toBe(false);
  expect(document.body.textContent).not.toContain("Quit the old MonoCode");
});

// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import { forceAllFeaturesOn } from "../../switches/model/featureSwitches";
import { newTab } from "../../workspace/model/layout";
import demo from "../model/__fixtures__/demo-pack.json";
import { startLearnHubSync } from "../model/hubSync";
import { usePacks } from "../model/packs";
import { recordExercise } from "../model/progress";
import type { Pack } from "../model/types";
import { startNotionSync } from "../notion/sync";
import { PlayDock } from "./PlayDock";

vi.mock("../../../app/shell/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("../../workspace/ui/PaneTree", () => ({ PaneTree: () => null }));
vi.mock("../model/hubSync", () => ({ startLearnHubSync: vi.fn() }));
vi.mock("../notion/sync", () => ({ startNotionSync: vi.fn() }));
vi.mock("../model/packs", () => ({ usePacks: vi.fn() }));

let root: Root;
let container: HTMLDivElement;

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  mockWindows("main");
  mockIPC(() => new Promise(() => {}), { shouldMockEvents: true });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  vi.mocked(usePacks).mockReturnValue({
    folder: "/packs", packs: [{ dir: "/packs/demo", pack: demo as Pack }], problems: [], status: "ready", readAt: 1,
  });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  await new Promise(resolve => setTimeout(resolve, 0));
  forceAllFeaturesOn(true);
  clearMocks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function button(label: string)
{
  return Array.from(container.querySelectorAll("button")).find(el =>
    el.textContent === label || el.getAttribute("aria-label") === label,
  )!;
}

it("opens from the busy title bar, switches to cards and gives Escape back to the trigger", async () => {
  const stop = vi.fn();
  vi.mocked(startLearnHubSync).mockImplementation(() => { throw new Error("offline"); });
  vi.mocked(startNotionSync).mockReturnValue(stop);
  const { default: App } = await import("../../../app/App");
  const session = { ...newSession("codex", "/tmp/demo"), busy: true };
  const tab = newTab(session.id);
  await act(async () => root.render(<App resumed={{
    sessions: [session], tabs: [tab], activeTabId: tab.id, projectCwd: session.cwd,
  }} />));
  expect(startLearnHubSync).toHaveBeenCalledOnce();
  expect(startNotionSync).toHaveBeenCalledOnce();
  const trigger = button("Play while agents work");
  expect(trigger.title).toBe("Play while agents work");
  expect(trigger.querySelector('[class*="animate-pulse"]')).toBeTruthy();
  await act(async () => trigger.click());
  expect(button("Rush").getAttribute("aria-selected")).toBe("true");
  act(() => button("Start round").click());
  expect(container.querySelectorAll(".rush-lane")).toHaveLength(2);
  act(() => button("Cards").click());
  expect(button("Cards").getAttribute("aria-selected")).toBe("true");
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  act(() => { button("Close play panel").dispatchEvent(space); });
  expect(space.defaultPrevented).toBe(false);
  act(() => button("Reveal").click());
  act(() => { trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "2", bubbles: true })); });
  expect(container.textContent).toContain("1 of 2");
  act(() => button("Got it").click());
  expect(container.textContent).toContain("2 of 2");
  act(() => button("Rush").click());
  expect(container.querySelectorAll(".rush-lane")).toHaveLength(2);
  act(() => button("Cards").click());
  expect(container.textContent).toContain("2 of 2");
  const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  await act(async () => { window.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(true);
  expect(container.querySelector(".play-dock")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(button("Play while agents work")).toBe(trigger);
  await act(async () => trigger.click());
  act(() => button("Close play panel").click());
  expect(document.activeElement).toBe(trigger);
  await act(async () => forceAllFeaturesOn(false));
  expect(button("Play while agents work")).toBeUndefined();
  expect(stop).toHaveBeenCalledOnce();
}, 30_000);

it("starts a fresh Cards queue when a failed exercise brings back the last session's cards", () => {
  const now = vi.spyOn(Date, "now").mockReturnValue(1000);
  try {
    act(() => root.render(<PlayDock busy={false} onClose={vi.fn()} />));
    act(() => button("Cards").click());
    for (let i = 0; i < 2; i++) {
      act(() => button("Reveal").click());
      act(() => button("Got it").click());
    }
    expect(button("Done")).toBeTruthy();
    expect(container.textContent).toContain("+2 XP");
    now.mockReturnValue(2000);
    act(() => recordExercise("demo", "pairs", "failed"));
    expect(container.textContent).toContain("1 of 2");
    expect(button("Reveal")).toBeTruthy();
    expect(button("Done")).toBeUndefined();
    now.mockReturnValue(3000);
    for (let i = 0; i < 2; i++) {
      act(() => button("Reveal").click());
      act(() => button("Missed").click());
    }
    expect(container.textContent).toContain("+0 XP");
  } finally {
    now.mockRestore();
  }
});

it("announces completion only after agents have been busy while the dock is open", () => {
  const render = (busy: boolean) => act(() => root.render(<PlayDock busy={busy} onClose={vi.fn()} />));
  render(false);
  expect(container.textContent).not.toContain("Your agents are done");
  render(true);
  render(false);
  expect(container.textContent).toContain("Your agents are done");
  render(true);
  expect(container.textContent).not.toContain("Your agents are done");
});

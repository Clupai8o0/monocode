// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { clearMocks, mockIPC, mockWindows } from "@tauri-apps/api/mocks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession } from "../../sessions/model/session";
import { clearFeatureSwitchTestOverride, forceAllFeaturesOn } from "../../switches/model/featureSwitches";
import { newTab } from "../../workspace/model/layout";
import demo from "../../learning/model/__fixtures__/demo-pack.json";
import { startLearnHubSync } from "../../learning/model/hubSync";
import { usePacks } from "../../learning/model/packs";
import type { Pack } from "../../learning/model/types";
import { startNotionSync } from "../../learning/notion/sync";
import { GamesDock } from "./GamesDock";

vi.mock("../../../app/shell/Sidebar", () => ({ Sidebar: () => null }));
vi.mock("../../workspace/ui/PaneTree", () => ({ PaneTree: () => null }));
vi.mock("../../learning/model/hubSync", () => ({ startLearnHubSync: vi.fn() }));
vi.mock("../../learning/notion/sync", () => ({ startNotionSync: vi.fn() }));
vi.mock("../../learning/model/packs", () => ({ usePacks: vi.fn() }));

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

it("opens from the busy title bar, switches games and gives Escape back to the trigger", async () => {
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
  expect(button("Blocks").getAttribute("aria-selected")).toBe("true");
  act(() => button("Runner").click());
  expect(button("Runner").getAttribute("aria-selected")).toBe("true");
  expect(container.textContent).toContain("Hold to jump higher");
  act(() => button("Close play panel").focus());
  const space = new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true });
  act(() => { button("Close play panel").dispatchEvent(space); });
  expect(space.defaultPrevented).toBe(false);
  const escape = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  await act(async () => { window.dispatchEvent(escape); });
  expect(escape.defaultPrevented).toBe(true);
  expect(container.querySelector(".games-dock")).toBeNull();
  expect(document.activeElement).toBe(trigger);
  expect(button("Play while agents work")).toBe(trigger);
  await act(async () => trigger.click());
  expect(button("Runner").getAttribute("aria-selected")).toBe("true");
  act(() => button("Close play panel").click());
  expect(document.activeElement).toBe(trigger);
  localStorage.setItem("monocode.features", JSON.stringify({ learn: false }));
  await act(async () => clearFeatureSwitchTestOverride());
  expect(button("Play while agents work")).toBe(trigger);
  await act(async () => trigger.click());
  expect(button("Blocks")).toBeTruthy();
  await act(async () => forceAllFeaturesOn(false));
  expect(container.querySelector(".games-dock")).toBeNull();
  expect(button("Play while agents work")).toBeUndefined();
  expect(stop).toHaveBeenCalledOnce();
}, 30_000);

it("announces completion only after agents have been busy while the dock is open", () => {
  const render = (busy: boolean) => act(() => root.render(<GamesDock busy={busy} onClose={vi.fn()} />));
  render(false);
  expect(container.textContent).not.toContain("Your agents are done");
  render(true);
  render(false);
  expect(container.textContent).toContain("Your agents are done");
  render(true);
  expect(container.textContent).not.toContain("Your agents are done");
});

it("leaves Escape to dialogs, menus, composition and earlier handlers", () => {
  const close = vi.fn();
  act(() => root.render(<GamesDock busy={false} onClose={close} />));
  for (const role of ["dialog", "menu"]) {
    const overlay = document.createElement("div");
    overlay.setAttribute("role", role);
    container.append(overlay);
    overlay.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  }
  window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", isComposing: true }));
  const claimed = new KeyboardEvent("keydown", { key: "Escape", cancelable: true });
  claimed.preventDefault();
  window.dispatchEvent(claimed);
  expect(close).not.toHaveBeenCalled();
});

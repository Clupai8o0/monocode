// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  listAutomations,
  newAutomationDraft,
  notifyAutomationsChanged,
  peekAutomations,
  type Automation,
} from "../model/automations";
import { AutomationsView } from "./AutomationsView";
import { createMono, saveMonoName } from "../../monos/model/mono";
import { habitSchedule, newHabit, serializeHabits } from "../../monos/model/monoHabits";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));
vi.mock("@tauri-apps/api/event", () => ({ listen: async () => () => {} }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({
    isMaximized: async () => false,
    onResized: async () => () => {},
  }),
}));

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const storage = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  notifyAutomationsChanged();
  invoke.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the cached automation list immediately and refreshes it without a loading screen", async () => {
  const automation: Automation = {
    ...newAutomationDraft("/work/project", "codex", "model"),
    id: "test-automation",
    name: "Daily review",
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
  };
  invoke.mockResolvedValue([automation]);
  await listAutomations();
  let finish!: (automations: Automation[]) => void;
  const refresh = new Promise<Automation[]>((resolve) => {
    finish = resolve;
  });
  invoke.mockReturnValue(refresh);
  await act(async () =>
    root.render(
      createElement(AutomationsView, {
        cwd: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onLaunch: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    ),
  );
  expect(
    container.querySelector('[aria-label="Open Daily review"]'),
  ).not.toBeNull();
  expect(container.querySelector(".animate-spin")).toBeNull();

  await act(async () => finish([{ ...automation, name: "Updated review" }]));
  expect(
    container.querySelector('[aria-label="Open Updated review"]'),
  ).not.toBeNull();
  expect(
    container.querySelector('[aria-label="Open Daily review"]'),
  ).toBeNull();
});

it("invalidates the cached list when an automation changes", async () => {
  invoke.mockResolvedValue([]);
  await listAutomations();
  expect(peekAutomations()).toEqual([]);
  notifyAutomationsChanged();
  expect(peekAutomations()).toBeNull();
});

it("lists habits without automations, filters them and keeps the switch separate from opening", async () => {
  const here = createMono(["/work/project"]);
  const there = createMono(["/work/other"]);
  saveMonoName(here.id, "Helper");
  saveMonoName(there.id, "Reviewer");
  const habit = newHabit({
    name: "Disk check",
    schedule: habitSchedule({ kind: "weekly", dayOfWeek: 0, time: "10:00" }),
    instructions: "Report low space",
  }, Date.now());
  const files = new Map([
    [here.id, serializeHabits([habit])],
    [there.id, serializeHabits([{ ...habit, name: "Worktree check", enabled: false }])],
  ]);
  invoke.mockImplementation(async (command: string, args) => {
    if (command === "mono_read") return { text: files.get(args.mono), hash: "old" };
    if (command === "mono_save") {
      files.set(args.mono, args.text);
      return "saved";
    }
    return [];
  });
  const onOpenMono = vi.fn();
  const render = (scopeProject?: string) => act(async () => {
    root.render(createElement(AutomationsView, {
      recents: [], onClose: vi.fn(), onLaunch: vi.fn(), onOpenSession: vi.fn(),
      onOpenMono, scopeProject,
    }));
  });
  const section = () => container.querySelector('section[aria-label="Monos"]');
  const toggle = () => container.querySelector<HTMLButtonElement>('[role="switch"][aria-label="Disk check, Helper"]')!;
  await render();
  expect(container.textContent).not.toContain("No automations yet");
  expect(section()?.querySelectorAll(".pixel-mascot")).toHaveLength(2);
  expect(section()?.textContent).toMatch(/Helper · Sun/);
  expect(section()?.textContent).toContain("Reviewer · Paused");
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(onOpenMono).not.toHaveBeenCalled();
  await act(async () => container.querySelector<HTMLButtonElement>('[aria-label="Open Disk check, Helper"]')!.click());
  expect(onOpenMono).toHaveBeenCalledWith(here.id);
  const filter = (value: string) => act(async () => {
    const input = container.querySelector<HTMLInputElement>('input[placeholder="Filter automations"]')!;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await filter("REVIEWER");
  expect(section()?.textContent).not.toContain("Disk check");
  expect(section()?.textContent).toContain("Worktree check");
  await filter("disk");
  expect(section()?.textContent).toContain("Disk check");
  await filter("");
  await render("/work/project");
  expect(section()?.textContent).not.toContain("Worktree check");
  expect(section()?.textContent).toContain("Disk check");
  await render("/elsewhere");
  expect(section()).toBeNull();
  expect(container.textContent).toContain("No automations yet");
});

it("lists only automations for the scoped project, plus project-less ones", async () => {
  const automation = (id: string, name: string, cwd: string): Automation => ({
    ...newAutomationDraft(cwd, "codex", "model"),
    id,
    name,
    nextRunAt: 0,
    createdAt: 1,
    updatedAt: 1,
  });
  invoke.mockImplementation(async (command: string) =>
    command.includes("run")
      ? []
      : [
          automation("here", "Here review", "/work/project"),
          automation("there", "There review", "/work/other"),
          automation("home", "Home review", "~"),
        ],
  );
  await act(async () =>
    root.render(
      createElement(AutomationsView, {
        cwd: "/work/project",
        scopeProject: "/work/project",
        recents: [],
        onClose: vi.fn(),
        onLaunch: vi.fn(),
        onOpenSession: vi.fn(),
      }),
    ),
  );
  const shown = (name: string) =>
    container.querySelector(`[aria-label="Open ${name}"]`) != null;
  expect(shown("Here review")).toBe(true);
  expect(shown("Home review")).toBe(true);
  expect(shown("There review")).toBe(false);
});

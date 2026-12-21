// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import { saveSidebarDensity } from "../../features/settings/model/appearance";
import { Gamepad, GraduationCap } from "../../shared/ui/icons";
import {
  loadPinnedProjects,
  loadProjectRailOrder,
  savePinnedProjects,
  saveProjectRailOrder,
} from "../../features/projects/model/recents";
import { ProjectRail } from "./ProjectRail";

it("groups Classic actions into one icon row until Comfortable is selected", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onLearn = vi.fn();
  try {
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "~",
      recents: [],
      onOpenProject: vi.fn(),
      onSelectProject: vi.fn(),
      onOpenInbox: vi.fn(),
      inboxUnseen: true,
      onOpenNotes: vi.fn(),
      onOpenAutomations: vi.fn(),
      learningItems: [
        { label: "Learn", icon: GraduationCap, onClick: onLearn, active: true, badge: 3 },
        { label: "Play", icon: Gamepad, onClick: vi.fn(), shortcut: "Alt+P" },
      ],
    })));
    const actions = [...container.querySelectorAll<HTMLButtonElement>("[data-rail-tip]")];
    const [inbox, , , learn, play] = actions;
    expect(actions.map((item) => item.getAttribute("aria-label"))).toEqual([
      "Inbox, new items", "Notes", "Automations", "Learn", "Play",
    ]);
    for (const item of actions) {
      expect(item.parentElement).toBe(inbox.parentElement);
      expect(item.querySelector("svg")).not.toBeNull();
      expect(item.textContent).not.toContain(item.dataset.railTip);
    }
    expect(inbox.dataset.railTip).toBe("Inbox");
    expect(inbox.querySelector("span.bg-accent")).not.toBeNull();
    expect(inbox.getAttribute("aria-pressed")).toBe("false");
    expect(learn.getAttribute("aria-pressed")).toBe("true");
    expect(learn.textContent).toBe("3");
    act(() => learn.click());
    expect(onLearn).toHaveBeenCalledOnce();
    act(() => play.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    expect(document.querySelector("[data-rail-tooltip]")?.textContent).toBe("PlayAlt+P");

    await act(async () => inbox.dispatchEvent(new MouseEvent("contextmenu", { bubbles: true })));
    expect(document.querySelector('[aria-label="Inbox actions"]')).not.toBeNull();
    act(() => saveSidebarDensity("comfortable"));
    expect(container.querySelector("[data-rail-tip]")).toBeNull();
    expect(container.querySelector('[aria-label="Notes"]')?.textContent).toBe("Notes");
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("keeps imported pins and order when Settings remounts a stale rail before reload", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const imported = ["/tmp/old-b", "/tmp/old-a"];
  try {
    savePinnedProjects([imported[0]]);
    saveProjectRailOrder([...imported, "/tmp/here"]);
    act(() => root.render(createElement(ProjectRail, {
      cwd: "/tmp/here",
      recents: [{ path: "/tmp/here", openedAt: 1 }],
      settingsOpen: true,
      onOpenProject: vi.fn(),
      onSelectProject: vi.fn(),
    })));
    expect(loadPinnedProjects()).toEqual([imported[0]]);
    expect(loadProjectRailOrder()).toEqual([...imported, "/tmp/here"]);
  } finally {
    act(() => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

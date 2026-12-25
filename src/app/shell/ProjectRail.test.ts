// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  saveProjectRailWidth,
  saveSidebarDensity,
} from "../../features/settings/model/appearance";
import { IS_MAC } from "../../platform/tauri/platform";
import { saveProjectRailSort } from "../../features/settings/model/settings";
import { Gamepad, GraduationCap } from "../../shared/ui/icons";
import {
  saveProjectGroupAssignments,
  saveProjectGroups,
} from "../../features/projects/model/projectGroups";
import { markProjectsUsed, seedProjectUse } from "../../features/projects/model/projectUse";
import {
  loadPinnedProjects,
  loadProjectRailOrder,
  savePinnedProjects,
  saveProjectRailOrder,
} from "../../features/projects/model/recents";
import { pickerProjects } from "../../features/projects/ui/SearchableProjectPicker";
import type { LiveAgent } from "../../features/sessions/model/liveAgents";
import { publishProjectWork } from "../../features/sessions/model/projectWork";
import { publishProjectNeeds } from "../../features/needsYou/model/projectNeeds";
import { ProjectRail } from "./ProjectRail";
import { useProjectSpaces } from "./ProjectSpaces";

it("shows one work mark per project and describes the chats on the row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const working: LiveAgent = {
    id: "a", cwd: "/repo", title: "Fix", harness: "claude",
    activity: "Editing", needsApproval: false, done: false,
  };
  const needs = { ...working, id: "b", title: "Ship", activity: "Which tag?", needsApproval: true };
  const done = { ...working, id: "c", title: "Test", done: true, durationMs: 12_000 };
  try {
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/repo",
      recents: [{ path: "/repo", openedAt: 1 }, { path: "/workers", openedAt: 2 }],
      busyPaths: ["/workers"],
      onOpenProject: vi.fn(),
      onSelectProject: vi.fn(),
    })));
    const button = (path: string) =>
      container.querySelector<HTMLButtonElement>(`[data-project-path="${path}"] > button`)!;
    const row = button("/repo");
    const worker = button("/workers");
    expect(worker.title).toBe("workers\n/workers\nWorking");
    expect(worker.getAttribute("aria-label")).toBe("workers, working");
    expect(worker.querySelector('[data-project-working="1"]')).not.toBeNull();

    act(() => {
      publishProjectNeeds(new Map([["/repo", 1]]));
      publishProjectWork([needs, working, done]);
    });
    expect(row.title).toBe(
      "repo\n/repo\nNeeds you: Ship · Which tag?\nWorking: Fix · Editing\nDone: Test · 12s",
    );
    expect(row.getAttribute("aria-label")).toBe("repo, 1 working, 1 needs you, 1 done");
    const spinner = row.querySelector('[data-project-working="1"]')!;
    expect(spinner.getAttribute("aria-hidden")).toBe("true");
    expect(spinner.textContent).not.toMatch(/\d/);
    // A finished chat shows beside the ones still working, then the badge.
    const finished = spinner.nextElementSibling;
    expect(finished?.getAttribute("data-project-done")).toBe("1");
    expect(finished?.nextElementSibling?.getAttribute("data-project-needs")).toBe("1");
    act(() => publishProjectWork([working, { ...working, id: "d" }]));
    expect(row.querySelector('[data-project-working="2"]')?.textContent).toMatch(/2$/);

    act(() => {
      publishProjectNeeds(new Map());
      publishProjectWork([done]);
    });
    expect(row.querySelector("[data-project-working]")).toBeNull();
    const check = row.querySelector('[data-project-done="1"]')!;
    expect(check.getAttribute("aria-hidden")).toBe("true");
    expect(check.querySelector("svg")).not.toBeNull();
    expect(check.textContent).toBe("");
    expect(row.getAttribute("aria-label")).toBe("repo, 1 done");
    act(() => publishProjectWork([done, { ...done, id: "e" }]));
    expect(row.querySelector('[data-project-done="2"]')?.textContent).toBe("2");

    act(() => publishProjectWork([needs]));
    expect(row.querySelector("[data-project-working], [data-project-done]")).toBeNull();
    expect(row.getAttribute("aria-label")).toBe("repo, 1 needs you");
    // The words follow the badge, which also counts a failed chat.
    act(() => publishProjectNeeds(new Map([["/repo", 2]])));
    expect(row.getAttribute("aria-label")).toBe("repo, 2 need you");

    // A chat waiting on the user keeps its project busy without a spinner.
    const asking = { ...needs, cwd: "/workers" };
    act(() => publishProjectWork([asking, { ...done, cwd: "/workers" }]));
    expect(worker.querySelector("[data-project-working]")).toBeNull();
    expect(worker.querySelector('[data-project-done="1"]')).not.toBeNull();
    act(() => publishProjectWork([asking]));
    expect(worker.querySelector("[data-project-working], [data-project-done]")).toBeNull();
    // A worker with no chat row of its own brings the spinner back, and the
    // finished chat keeps its check.
    act(() => publishProjectWork([asking, { ...done, cwd: "/workers" }], ["/workers"]));
    expect(worker.querySelector('[data-project-working="1"]')).not.toBeNull();
    expect(worker.querySelector('[data-project-done="1"]')).not.toBeNull();
    expect(worker.getAttribute("aria-label")).toBe("workers, working, 1 needs you, 1 done");
    expect(worker.title).toBe(
      "workers\n/workers\nNeeds you: Ship · Which tag?\nDone: Test · 12s\nWorking",
    );
    act(() => {
      publishProjectNeeds(new Map());
      publishProjectWork([]);
    });
    expect(row.querySelector("[data-project-working], [data-project-done]")).toBeNull();
    expect(row.title).toBe("repo\n/repo");
    expect(row.getAttribute("aria-label")).toBe("repo");
  } finally {
    act(() => root.unmount());
    publishProjectWork([]);
    publishProjectNeeds(new Map());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("keeps project spaces and the picker in last-used order while browsing", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const recents = ["/a", "/b", "/c"].map((path, i) => ({ path, openedAt: i + 1 }));
  function Spaces({ cwd }: { cwd: string }) {
    return useProjectSpaces(recents, cwd).join(",");
  }
  try {
    saveProjectRailOrder(["/a", "/b", "/c"]);
    savePinnedProjects(["/c"]);
    seedProjectUse(recents);
    for (const current of ["/a", "/b"]) {
      act(() => root.render(createElement(Spaces, { cwd: current })));
      expect(container.textContent).toBe("/c,/b,/a");
      // The picker still leads with the open project, then the rail order.
      const projects = pickerProjects(recents, current);
      expect(projects.map((item) => item.path)).toEqual(
        current === "/a" ? ["/a", "/c", "/b"] : ["/b", "/c", "/a"],
      );
    }
    act(() => saveProjectRailSort("manual"));
    expect(container.textContent).toBe("/c,/a,/b");
    expect(pickerProjects(recents, "/b").map((item) => item.path))
      .toEqual(["/b", "/c", "/a"]);
    act(() => saveProjectRailSort("lastUsed"));
    expect(container.textContent).toBe("/c,/b,/a");
    act(() => markProjectsUsed(["/a"], 10));
    expect(container.textContent).toBe("/c,/a,/b");
    expect(pickerProjects(recents, "/other", "/b").map((item) => item.path))
      .toEqual(["/other", "/c", "/a", "/b"]);
  } finally {
    act(() => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("keeps the rail and spaces in sync after a manual reorder in either window", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const recents = ["/a", "/b"].map((path, openedAt) => ({ path, openedAt }));
  function Spaces() {
    return createElement("output", null, useProjectSpaces(recents, "/a").join(","));
  }
  function checkOrder(paths: string[]) {
    const rows = container.querySelectorAll<HTMLElement>("[data-project-path]");
    expect([...rows].map((row) => row.dataset.projectPath)).toEqual(paths);
    expect(container.querySelector("output")?.textContent).toBe(paths.join(","));
  }
  try {
    saveProjectRailSort("manual");
    saveProjectRailOrder(["/a", "/b"]);
    await act(async () => root.render([
      createElement(ProjectRail, {
        key: "rail", cwd: "/a", recents,
        onOpenProject: vi.fn(), onSelectProject: vi.fn(),
      }),
      createElement(Spaces, { key: "spaces" }),
    ]));
    checkOrder(["/a", "/b"]);
    const key = "monocode.projectRailOrder";
    localStorage.setItem(key, JSON.stringify(["/b", "/a"]));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
    checkOrder(["/b", "/a"]);
    act(() => saveProjectRailOrder(["/a", "/b"]));
    checkOrder(["/a", "/b"]);
    // A pin moves the project to the top of both, from this window or another.
    act(() => savePinnedProjects(["/b"]));
    checkOrder(["/b", "/a"]);
    const pinnedKey = "monocode.projectRailPinned";
    localStorage.setItem(pinnedKey, JSON.stringify([]));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: pinnedKey })));
    checkOrder(["/a", "/b"]);
  } finally {
    act(() => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("holds grouped and ungrouped rows under the pointer, then applies the latest use", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const onSelectProject = vi.fn();
  const recents = ["/a", "/b", "/c", "/d"].map((path, i) => ({ path, openedAt: i + 1 }));
  const rows = () => [...container.querySelectorAll<HTMLElement>("[data-project-path]")];
  const paths = () => rows().map((row) => row.dataset.projectPath);
  try {
    saveProjectGroups([{ id: "work", name: "Work", collapsed: false }]);
    saveProjectGroupAssignments({ "/a": "work", "/b": "work" });
    saveProjectRailOrder(recents.map((project) => project.path));
    seedProjectUse(recents);
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/b",
      recents,
      onOpenProject: vi.fn(),
      onSelectProject,
    })));
    expect(paths()).toEqual(["/b", "/a", "/d", "/c"]);
    const [, grouped, , ungrouped] = rows();
    act(() => grouped.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => markProjectsUsed(["/a", "/c"], 10));
    expect(paths()).toEqual(["/b", "/a", "/d", "/c"]);

    for (const row of [grouped, ungrouped]) {
      act(() => {
        row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
        window.dispatchEvent(new PointerEvent("pointermove", { clientY: 60 }));
      });
      expect(row.dataset.dragging).toBeUndefined();
      act(() => window.dispatchEvent(new PointerEvent("pointerup", { clientY: 60 })));
      act(() => row.click());
      expect(onSelectProject).toHaveBeenLastCalledWith(row.dataset.projectPath);
    }

    act(() => grouped.dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    expect(paths()).toEqual(["/a", "/b", "/c", "/d"]);
    act(() => markProjectsUsed(["/d"], 11));
    expect(paths()).toEqual(["/a", "/b", "/d", "/c"]);
    expect(loadProjectRailOrder()).toEqual(["/a", "/b", "/c", "/d"]);
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("does not restore a slot when another window archives a pinned project", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const root = createRoot(container);
  const recents = ["/a", "/b"].map((path, i) => ({ path, openedAt: i + 1 }));
  try {
    saveProjectRailOrder(["/a", "/b"]);
    savePinnedProjects(["/b"]);
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/a", recents, onOpenProject: vi.fn(), onSelectProject: vi.fn(),
    })));
    // The other window drops the slot and the pin; these recents are stale.
    localStorage.setItem("monocode.projectRailOrder", JSON.stringify(["/a"]));
    localStorage.setItem("monocode.projectRailPinned", JSON.stringify([]));
    act(() => window.dispatchEvent(
      new StorageEvent("storage", { key: "monocode.projectRailPinned" }),
    ));
    expect(loadProjectRailOrder()).toEqual(["/a"]);
  } finally {
    act(() => root.unmount());
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("holds the order when Last used is switched on under a resting pointer", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const recents = ["/a", "/b", "/c"].map((path, i) => ({ path, openedAt: i + 1 }));
  const rows = () => [...container.querySelectorAll<HTMLElement>("[data-project-path]")];
  const paths = () => rows().map((row) => row.dataset.projectPath);
  try {
    saveProjectRailSort("manual");
    saveProjectRailOrder(["/a", "/b", "/c"]);
    seedProjectUse(recents);
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/a", recents, onOpenProject: vi.fn(), onSelectProject: vi.fn(),
    })));
    expect(paths()).toEqual(["/a", "/b", "/c"]);
    const [row] = rows();
    act(() => row.dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    // Another window flips the setting: no new pointer event arrives here.
    act(() => saveProjectRailSort("lastUsed"));
    expect(paths()).toEqual(["/c", "/b", "/a"]);
    act(() => markProjectsUsed(["/a"], 10));
    expect(paths()).toEqual(["/c", "/b", "/a"]);
    act(() => rows()[0].dispatchEvent(new PointerEvent("pointerout", { bubbles: true })));
    expect(paths()).toEqual(["/a", "/c", "/b"]);
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

it("switches live and saves manual drags within grouped and ungrouped rows", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  const recents = ["/a", "/b", "/c", "/d"].map((path, i) => ({ path, openedAt: i + 1 }));
  const rows = () => [...container.querySelectorAll<HTMLElement>("[data-project-path]")];
  const paths = () => rows().map((row) => row.dataset.projectPath);
  function dragDown(index: number) {
    const items = rows();
    items.forEach((row, i) => {
      row.getBoundingClientRect = () => new DOMRect(0, i * 32, 100, 32);
    });
    const row = items[index];
    const clientY = index * 32 + 16;
    act(() => {
      row.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0, clientY }));
      window.dispatchEvent(new PointerEvent("pointermove", { clientY: clientY + 32 }));
    });
    expect(row.dataset.dragging).toBe("true");
    act(() => window.dispatchEvent(new PointerEvent("pointerup", { clientY: clientY + 32 })));
  }
  try {
    saveProjectGroups([{ id: "work", name: "Work", collapsed: false }]);
    saveProjectGroupAssignments({ "/a": "work", "/b": "work" });
    saveProjectRailOrder(["/a", "/c", "/b", "/d"]);
    seedProjectUse(recents);
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/b",
      recents,
      onOpenProject: vi.fn(),
      onSelectProject: vi.fn(),
    })));
    expect(paths()).toEqual(["/b", "/a", "/d", "/c"]);
    act(() => rows()[0].dispatchEvent(new PointerEvent("pointerover", { bubbles: true })));
    act(() => saveProjectRailSort("manual"));
    expect(paths()).toEqual(["/a", "/b", "/c", "/d"]);

    dragDown(0);
    expect(loadProjectRailOrder()).toEqual(["/b", "/c", "/a", "/d"]);
    dragDown(2);
    expect(loadProjectRailOrder()).toEqual(["/b", "/d", "/a", "/c"]);
    act(() => markProjectsUsed(["/a", "/c"], 10));
    expect(paths()).toEqual(["/b", "/a", "/d", "/c"]);

    // A different window switches back while the pointer is still inside.
    const key = "monocode.projectRailSort";
    localStorage.setItem(key, "lastUsed");
    act(() => window.dispatchEvent(new StorageEvent("storage", { key })));
    expect(paths()).toEqual(["/a", "/b", "/c", "/d"]);
    expect(loadProjectRailOrder()).toEqual(["/b", "/d", "/a", "/c"]);

    // A stale window must not drag an archived project back into storage.
    act(() => saveProjectRailSort("manual"));
    const orderKey = "monocode.projectRailOrder";
    localStorage.setItem(orderKey, JSON.stringify(["/b", "/d", "/a"]));
    act(() => window.dispatchEvent(new StorageEvent("storage", { key: orderKey })));
    dragDown(0);
    expect(loadProjectRailOrder()).toEqual(["/a", "/d", "/b"]);
    dragDown(2);
    expect(loadProjectRailOrder()).toEqual(["/a", "/d", "/b"]);
  } finally {
    act(() => root.unmount());
    container.remove();
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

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

it("shows the bell and Tidy once, in the strip or by Search when that is too narrow", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const container = document.createElement("div");
  const show = async (width: number, props: { visible?: boolean; headerless?: boolean } = {}) => {
    saveProjectRailWidth(width);
    const root = createRoot(container);
    await act(async () => root.render(createElement(ProjectRail, {
      cwd: "/repo", recents: [], onOpenProject: vi.fn(), onSelectProject: vi.fn(),
      needsControls: createElement("i", { id: "bell" }), ...props,
    })));
    const bells = container.querySelectorAll("#bell");
    const place = bells[0]?.closest("[data-needs-controls]") ? "strip"
      : bells[0]?.parentElement?.querySelector('[aria-label^="Search"]') ? "search" : "none";
    act(() => root.unmount());
    return [bells.length, place];
  };
  try {
    expect(await show(236)).toEqual([1, "strip"]);
    // The traffic lights take 78px of the strip on a Mac window.
    expect(await show(200)).toEqual([1, IS_MAC ? "search" : "strip"]);
    // Another header holds them while the rail is hidden or has no strip.
    expect(await show(240, { visible: false })).toEqual([0, "none"]);
    expect(await show(240, { headerless: true })).toEqual([0, "none"]);
  } finally {
    localStorage.clear();
    vi.unstubAllGlobals();
  }
});

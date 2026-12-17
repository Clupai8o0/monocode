// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { expect, it, vi } from "vitest";
import {
  loadPinnedProjects,
  loadProjectRailOrder,
  savePinnedProjects,
  saveProjectRailOrder,
} from "../../features/projects/model/recents";
import { ProjectRail } from "./ProjectRail";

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

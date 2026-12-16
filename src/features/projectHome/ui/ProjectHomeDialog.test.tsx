// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../model/usePlan", () => ({
  usePlan: vi.fn(),
}));

vi.mock("../model/readyList", () => ({
  useReadyItems: vi.fn(),
}));

vi.mock("./ReadyList", () => ({
  ReadyList: () => <div data-ready-list-mock />,
}));

import { usePlan } from "../model/usePlan";
import { useReadyItems } from "../model/readyList";
import { ProjectHomeDialog } from "./ProjectHomeDialog";

const mockedPlan = vi.mocked(usePlan);
const mockedReady = vi.mocked(useReadyItems);

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  mockedPlan.mockReset();
  mockedReady.mockReturnValue([]);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ProjectHomeDialog", () => {
  it("shows empty plan and ready copy", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    act(() => {
      root.render(
        <ProjectHomeDialog project="/p" name="My App" onClose={() => {}} />,
      );
    });
    const home = document.querySelector("[data-project-home]")!;
    expect(home.textContent).toContain("No plan yet");
    expect(home.textContent).toContain("sessions.suggest");
  });

  it("renders plan phases with status chips", () => {
    mockedPlan.mockReturnValue({
      status: "ready",
      path: "/p/docs/plan.md",
      plan: {
        title: "Roadmap",
        hasStatusColumn: true,
        phases: [
          {
            id: "p1",
            name: "Phase one",
            what: "Ship the feature",
            checks: [{ text: "Tests green", met: true }],
            status: "progress",
            statusNote: "Nov build",
          },
        ],
      },
    });
    act(() => {
      root.render(
        <ProjectHomeDialog project="/p" name="My App" onClose={() => {}} />,
      );
    });
    const phase = document.querySelector("[data-plan-phase='p1']")!;
    expect(phase.textContent).toContain("Phase one");
    expect(phase.textContent).toContain("In progress");
    expect(phase.textContent).toContain("Tests green");
    const pathLine = document.querySelector("[data-project-home] p[title]");
    expect(pathLine?.getAttribute("title")).toBe("/p/docs/plan.md");
    expect(pathLine?.textContent).toBe("docs/plan.md");
  });

  it("calls onOpenModels from the footer", () => {
    mockedPlan.mockReturnValue({ status: "loading" });
    const onOpenModels = vi.fn();
    act(() => {
      root.render(
        <ProjectHomeDialog
          project="/p"
          name="My App"
          onClose={() => {}}
          onOpenModels={onOpenModels}
        />,
      );
    });
    const btn = [...document.querySelectorAll("button")].find((b) =>
      b.textContent?.includes("Models for this project"),
    )!;
    act(() => btn.click());
    expect(onOpenModels).toHaveBeenCalledOnce();
  });
});
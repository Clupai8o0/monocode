// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../model/usePlan", () => ({
  usePlan: vi.fn(),
}));

vi.mock("../model/readyList", () => ({
  useReadyItems: vi.fn(),
  clearReadyItems: vi.fn(),
}));

import { closeProjectHome, openProjectHome } from "../model/homeOpen";
import { parsePlan } from "../model/planModel";
import { usePlan } from "../model/usePlan";
import { useReadyItems } from "../model/readyList";
import { ProjectHomeDialog } from "./ProjectHomeDialog";
import { ProjectHomeHost } from "./ProjectHomeHost";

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
  closeProjectHome();
  container.remove();
  vi.unstubAllGlobals();
});

function renderDialog() {
  act(() => {
    root.render(
      <ProjectHomeDialog
        project="/p"
        name="My App"
        onClose={vi.fn()}
        onOpenSession={vi.fn()}
      />,
    );
  });
}

describe("ProjectHomeDialog", () => {
  it("counts only unstarted items above Plan and opens started sessions from the host", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    const item = {
      id: "r1",
      project: "/p",
      title: "Waiting",
      launch: { prompt: "x", cwd: "/p", harness: "claude", reveal: false },
      reason: "suggested",
      addedAt: 1,
    } as const;
    mockedReady.mockReturnValue([
      item,
      {
        ...item,
        id: "r2",
        title: "Started task",
        startedAt: 2,
        sessionId: "s2",
      },
    ]);
    const onOpenSession = vi.fn();
    openProjectHome("/p");
    act(() => root.render(<ProjectHomeHost onOpenSession={onOpenSession} />));
    const home = document.querySelector("[data-project-home]")!;
    expect([...home.querySelectorAll("h3")].map((h) => h.textContent)).toEqual([
      "Ready to start (1)",
      "Plan",
    ]);
    const started = home.querySelector<HTMLButtonElement>(
      "[data-ready-item][data-started] button",
    )!;
    expect(started.textContent).toBe("Started task");
    act(() => started.click());
    expect(onOpenSession).toHaveBeenCalledWith("s2");
    expect(document.querySelector("[data-project-home]")).toBeNull();
  });

  it.each(["Done", "Built"])("toggles a %s phase and its checks", (status) => {
    mockedPlan.mockReturnValue({
      status: "ready",
      path: "/p/docs/plan.md",
      plan: parsePlan(`| Phase | What | Done when | Status |
|---|---|---|---|
| 1 Phase 1 | Work for phase 1 | ✓ check 1a | ${status} |`),
    });
    renderDialog();
    const phase = document.querySelector('[data-plan-phase="1"]')!;
    expect(phase.textContent).toContain("Phase 1");
    expect(phase.textContent).toContain(status);
    expect(phase.textContent).not.toContain("Work for phase 1");
    expect(phase.textContent).not.toContain("Check 1a");
    const toggle = phase.querySelector("button")!;
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    act(() => toggle.click());
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(phase.textContent).toContain("Work for phase 1");
    expect(phase.textContent).toContain("Check 1a");
    act(() => toggle.click());
    expect(phase.textContent).not.toContain("Check 1a");
  });

  it("shows empty plan and ready copy", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    renderDialog();
    const home = document.querySelector("[data-project-home]")!;
    expect(home.textContent).toContain("Ready to start (0)");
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
    renderDialog();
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
          onOpenSession={vi.fn()}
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

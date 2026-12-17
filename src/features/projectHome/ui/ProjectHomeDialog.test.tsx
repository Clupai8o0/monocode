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
import { createPlanPrompt, SUGGEST_TASKS_PROMPT } from "../model/homePrompts";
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

function buttonByText(text: string): HTMLButtonElement | undefined {
  return [...document.querySelectorAll("button")].find(
    (button) => button.textContent === text,
  );
}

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

  it("shows empty plan and ready copy, with no actions when chats can't open", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    renderDialog();
    const home = document.querySelector("[data-project-home]")!;
    expect(home.textContent).toContain("Ready to start (0)");
    expect(home.textContent).toContain("No plan yet");
    expect(home.textContent).not.toContain("sessions.suggest");
    expect(buttonByText("Ask an agent to suggest tasks")).toBeUndefined();
    expect(buttonByText("Create a plan")).toBeUndefined();
  });

  it("still offers suggestions when every Ready item has started, and keeps the started rows", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    mockedReady.mockReturnValue([
      {
        id: "r2",
        project: "/p",
        title: "Started task",
        launch: { prompt: "x", cwd: "/p", harness: "claude", reveal: false },
        reason: "suggested",
        addedAt: 1,
        startedAt: 2,
        sessionId: "s2",
      },
    ]);
    openProjectHome("/p");
    act(() =>
      root.render(
        <ProjectHomeHost onOpenSession={vi.fn()} onNewChat={vi.fn()} />,
      ),
    );
    const home = document.querySelector("[data-project-home]")!;
    expect(home.textContent).toContain("Ready to start (0)");
    expect(buttonByText("Ask an agent to suggest tasks")).toBeDefined();
    expect(home.querySelector("[data-ready-item][data-started]")).not.toBeNull();
  });

  it("empty states open a new chat with a starter prompt and close", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    const onNewChat = vi.fn();
    openProjectHome("/p");
    act(() =>
      root.render(
        <ProjectHomeHost onOpenSession={vi.fn()} onNewChat={onNewChat} />,
      ),
    );
    act(() => buttonByText("Ask an agent to suggest tasks")!.click());
    expect(onNewChat).toHaveBeenCalledWith("/p", SUGGEST_TASKS_PROMPT);
    expect(SUGGEST_TASKS_PROMPT).toContain("sessions.suggest");
    expect(document.querySelector("[data-project-home]")).toBeNull();

    openProjectHome("/p");
    act(() =>
      root.render(
        <ProjectHomeHost onOpenSession={vi.fn()} onNewChat={onNewChat} />,
      ),
    );
    act(() => buttonByText("Create a plan")!.click());
    expect(onNewChat).toHaveBeenLastCalledWith("/p", createPlanPrompt());
    expect(createPlanPrompt()).toContain("docs/plan.md");
    expect(createPlanPrompt()).toContain(
      "| Phase | What | Done when | Status |",
    );
  });

  it("offers a roadmap table when the plan file has none", () => {
    mockedPlan.mockReturnValue({
      status: "ready",
      path: "/p/ROADMAP.md",
      plan: null,
    });
    const onNewChat = vi.fn();
    act(() =>
      root.render(
        <ProjectHomeDialog
          project="/p"
          name="My App"
          onClose={vi.fn()}
          onOpenSession={vi.fn()}
          onNewChat={onNewChat}
        />,
      ),
    );
    const home = document.querySelector("[data-project-home]")!;
    expect(home.textContent).toContain("ROADMAP.md has no roadmap table yet");
    act(() => buttonByText("Add a roadmap table")!.click());
    const prompt = onNewChat.mock.calls[0]?.[0] as string;
    expect(prompt).toBe(createPlanPrompt("ROADMAP.md"));
    expect(prompt).toContain("Add a roadmap table to ROADMAP.md");
    expect(prompt).not.toContain("docs/plan.md");
  });

  it("puts Ready first and the plan beside it in its own scrolling column", () => {
    mockedPlan.mockReturnValue({ status: "none" });
    renderDialog();
    const home = document.querySelector("[data-project-home]")!;
    const columns = [...home.children];
    expect(columns[0]?.hasAttribute("data-project-home-ready")).toBe(true);
    expect(columns[1]?.hasAttribute("data-project-home-plan")).toBe(true);
    expect(home.className).toContain("sm:grid-cols-");
    for (const column of columns) {
      expect(column.className).toContain("sm:overflow-y-auto");
    }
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

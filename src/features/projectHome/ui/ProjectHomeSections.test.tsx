// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openPathWithDefaultApp } from "../../../platform/tauri/fs";
import { publishNeedsItems } from "../../needsYou/model/projectNeeds";
import { newSession } from "../../sessions/model/session";
import { useHandoff } from "../model/handoff";
import {
  notifyProjectHomeSessionsChanged,
  registerProjectHomeActions,
} from "../model/homeActions";
import { createPlanPrompt, SUGGEST_TASKS_PROMPT } from "../model/homePrompts";
import { parsePlan } from "../model/planModel";
import { useReadyItems } from "../model/readyList";
import { usePlan } from "../model/usePlan";
import { ProjectHomeSections } from "./ProjectHomeSections";

vi.mock("../model/handoff", () => ({ useHandoff: vi.fn() }));
vi.mock("../model/readyList", () => ({ useReadyItems: vi.fn() }));
vi.mock("../model/usePlan", () => ({ usePlan: vi.fn() }));
vi.mock("../../../platform/tauri/fs", () => ({
  openPathWithDefaultApp: vi.fn(async () => {}),
}));

const openSession = vi.fn();
const newChat = vi.fn();
const after = vi.fn();
let container: HTMLDivElement;
let root: Root;
let unregister: () => void;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  root = createRoot(container);
  vi.mocked(usePlan).mockReturnValue({ status: "none" });
  vi.mocked(useReadyItems).mockReturnValue([]);
  vi.mocked(useHandoff).mockReturnValue({ status: "loading" });
  const session = {
    ...newSession("codex", "/p"),
    id: "s",
    title: "codex · Pick a colour",
  };
  unregister = registerProjectHomeActions({
    openSession,
    newChat,
    lookupSession: (id) => (id === session.id ? session : undefined),
  });
});

afterEach(() => {
  act(() => root.unmount());
  unregister();
  publishNeedsItems([]);
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

function renderInline() {
  act(() =>
    root.render(
      <ProjectHomeSections
        project="/p"
        variant="inline"
        onAfterAction={after}
      />,
    ),
  );
}

function sections() {
  return [
    ...container.querySelectorAll<HTMLElement>("[data-home-section]"),
  ].map((section) => section.dataset.homeSection);
}

it("keeps just the roadmap when inline lists are empty and starts a plan chat", () => {
  renderInline();
  expect(
    container.querySelector('[data-project-home-sections="inline"]'),
  ).not.toBeNull();
  expect(sections()).toEqual(["roadmap"]);
  act(() => container.querySelector("button")!.click());
  expect(newChat).toHaveBeenCalledWith("/p", createPlanPrompt());
  expect(after).toHaveBeenCalledOnce();
});

it("shows only the first case per known session and opens the session before closing", () => {
  renderInline();
  act(() =>
    publishNeedsItems([
      { key: "1", sessionId: "s", kind: "approval", projectPath: "/p/" },
      { key: "2", sessionId: "s", kind: "question", projectPath: "/p" },
      { key: "3", sessionId: "gone", kind: "limit", projectPath: "/p" },
    ]),
  );
  expect(sections()).toEqual(["needs", "roadmap"]);
  const rows = container.querySelectorAll<HTMLButtonElement>(
    '[data-home-section="needs"] button',
  );
  expect(rows).toHaveLength(1);
  expect(rows[0].textContent).toContain("Pick a colour");
  expect(rows[0].textContent).not.toContain("codex");
  expect(rows[0].textContent).toContain("Needs approval");
  act(() => rows[0].click());
  expect(openSession).toHaveBeenCalledWith("s");
  expect(openSession).toHaveBeenCalledBefore(after);
});

it("shows a renamed session's new title in Needs you", () => {
  let session = { ...newSession("codex", "/p"), id: "r", title: "codex · Old name" };
  const restore = registerProjectHomeActions({
    openSession,
    newChat,
    lookupSession: (id) => (id === session.id ? session : undefined),
  });
  renderInline();
  act(() =>
    publishNeedsItems([
      { key: "1", sessionId: "r", kind: "question", projectPath: "/p" },
    ]),
  );
  expect(container.textContent).toContain("Old name");
  session = { ...session, title: "codex · New name" };
  act(() => notifyProjectHomeSessionsChanged());
  expect(container.textContent).toContain("New name");
  expect(container.textContent).not.toContain("Old name");
  restore();
});

it("keeps started tasks inline and shows the latest handoff with its age", () => {
  vi.mocked(useReadyItems).mockReturnValue([
    {
      id: "task",
      title: "Fix CI",
      project: "/p",
      reason: "suggested",
      addedAt: 1,
      launch: { prompt: "fix", cwd: "/p", harness: "codex", reveal: false },
      startedAt: 2,
      sessionId: "s",
    },
  ]);
  const path = "/p/.claude/handoff.md";
  vi.mocked(useHandoff).mockReturnValue({
    status: "ready",
    path,
    mtimeMs: Date.now() - 3 * 3_600_000,
    summary: { heading: "Latest build", lines: ["CI passed", "Try the app"] },
  });
  renderInline();
  expect(sections()).toEqual(["ready", "handoff", "roadmap"]);
  expect(container.textContent).not.toContain("Nothing waiting");
  const handoff = container.querySelector('[data-home-section="handoff"]')!;
  expect(handoff.textContent).toContain("3 h ago");
  expect(handoff.textContent).toContain("Latest build");
  expect(handoff.textContent).toContain("CI passed");
  act(() => handoff.querySelector("button")!.click());
  expect(openPathWithDefaultApp).toHaveBeenCalledWith(path);
  act(() =>
    container
      .querySelector<HTMLButtonElement>("[data-started] button")!
      .click(),
  );
  expect(openSession).toHaveBeenCalledWith("s");
  expect(after).toHaveBeenCalledOnce();
});

it("puts active phases first and opens upcoming details on demand", () => {
  vi.mocked(usePlan).mockReturnValue({
    status: "ready",
    path: "/p/docs/plan.md",
    plan: parsePlan(`| Phase | What | Done when | Status |
|---|---|---|---|
| 1 Setup | Init | CI passes | Done |
| 2 Export | Save files | Output opens | Not started |
| 3 Login | Sign in | ✓ Form shows; Errors show | Blocked |`),
  });
  renderInline();
  const phases = [
    ...container.querySelectorAll<HTMLElement>("[data-plan-phase]"),
  ];
  expect(phases.map((phase) => phase.dataset.planPhase)).toEqual([
    "3",
    "2",
    "1",
  ]);
  expect(phases[0].querySelectorAll("li")).toHaveLength(2);
  expect(phases[1].textContent).toContain("Up next");
  expect(phases[1].textContent).not.toContain("Save files");
  act(() => phases[1].querySelector("button")!.click());
  expect(phases[1].textContent).toContain("Save files");
  expect(phases[1].textContent).toContain("Output opens");
  expect(phases[2].closest("[inert]")).not.toBeNull();
});

it("puts the dialog header first in Ready to start and uses registered actions ahead of fallbacks", () => {
  const fallback = vi.fn();
  act(() =>
    root.render(
      <ProjectHomeSections
        project="/p"
        variant="dialog"
        header={<span>Suggestion</span>}
        fallbackActions={{ newChat: fallback }}
        onAfterAction={after}
      />,
    ),
  );
  expect(container.textContent).toMatch(/^Ready to start 0Suggestion/);
  act(() =>
    container
      .querySelector<HTMLButtonElement>("[data-project-home-ready] button")!
      .click(),
  );
  expect(newChat).toHaveBeenCalledWith("/p", SUGGEST_TASKS_PROMPT);
  expect(newChat).toHaveBeenCalledBefore(after);
  expect(fallback).not.toHaveBeenCalled();
});

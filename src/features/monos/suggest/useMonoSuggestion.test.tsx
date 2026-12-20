// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { openProjectHome } from "../../projectHome/model/homeOpen";
import { ProjectHomeHost } from "../../projectHome/ui/ProjectHomeHost";
import {
  clearComposerDraft,
  getComposerDraft,
  setComposerDraft,
} from "../../sessions/model/draftCache";
import { notifyGitChanged } from "../../../platform/tauri/fs";
import { newSession } from "../../sessions/model/session";
import { saveMonosEnabled } from "../../settings/model/settings";
import type { Worktree } from "../../source-control/model/worktrees";
import { findMono, saveMonoSessionId } from "../model/mono";
import { clearHabitRun, markHabitRun } from "../model/monoHabits";
import { AUDITOR_MONO } from "../starters/auditorMono";
import { GRAFT_MONO } from "../starters/graftMono";
import { seedStarterMonos, starterMonoId } from "../starters/starterMono";
import { MonoSuggestionChip } from "./MonoSuggestionChip";
import { readMonoSnoozes, type ProjectSigns } from "./monoSuggestions";
import { draftMonoSuggestion, useMonoSuggestion } from "./useMonoSuggestion";

const api = vi.hoisted(() => ({
  signs: vi.fn(),
  trees: vi.fn(),
  policy: vi.fn(),
  changed: () => {},
}));
vi.mock("../../projectHome/model/usePlan", () => ({
  usePlan: () => ({ status: "none" }),
}));
vi.mock("@tauri-apps/api/core", async (original) => ({
  ...(await original<typeof import("@tauri-apps/api/core")>()),
  invoke: async (cmd: string, args: { path: string; project: string }) => {
    if (cmd === "operator_policy_load") return api.policy();
    if (cmd === "operator_path_canonical")
      return args.path === "/alias" ? "/private/checkout" : args.path;
    if (cmd === "project_signs") return api.signs(args.project);
    throw new Error(cmd);
  },
}));
vi.mock("@tauri-apps/api/event", () => ({
  listen: async (_name: string, fn: () => void) => {
    api.changed = fn;
  },
}));
vi.mock("../../source-control/model/worktrees", async (original) => ({
  ...(await original<typeof import("../../source-control/model/worktrees")>()),
  listWorktrees: api.trees,
}));

const clear: ProjectSigns = {
  conflictedFiles: 0,
  operation: null,
  emptyFolder: false,
  diskFreeBytes: null,
  diskTotalBytes: null,
};
const conflict = { ...clear, conflictedFiles: 1 };
const open = vi.fn();
const renders = vi.fn();
const day = 86_400_000;
let container: HTMLDivElement;
let root: Root;
let draftChanged: () => void;
type Input = Parameters<typeof useMonoSuggestion>[0];

function Probe(input: Input) {
  renders();
  const { chip, onDraftChange } = useMonoSuggestion(input);
  draftChanged = onDraftChange;
  return chip && <MonoSuggestionChip {...chip} />;
}

function chat(cwd: string) {
  return {
    place: "chat" as const,
    session: newSession("codex", cwd),
    visible: true,
    remote: false,
    onOpenMono: open,
  };
}

async function render(...inputs: Input[]) {
  await act(async () => {
    root.render(inputs.map((input, i) => <Probe key={i} {...input} />));
  });
}

function focus() {
  return act(async () => {
    window.dispatchEvent(new Event("focus"));
  });
}

beforeEach(async () => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  await seedStarterMonos();
  open.mockReset();
  api.policy.mockReset().mockResolvedValue(JSON.stringify({ clientFolders: ["/private"] }));
  api.signs.mockReset().mockResolvedValue(conflict);
  api.trees.mockReset().mockResolvedValue({ worktrees: [] });
  container = document.createElement("div");
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

it("shares in-flight reads, throttles focus and visibility, and refreshes after a turn without polling", async () => {
  const a = chat("/cache");
  const b = chat("/cache/");
  let finish!: (value: ProjectSigns) => void;
  api.signs.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await render(a, b);
  vi.advanceTimersByTime(70_000);
  await focus();
  expect(api.signs).toHaveBeenCalledTimes(1);
  await act(async () => finish(conflict));
  expect(container.querySelectorAll("[data-mono-suggestion=conflict]")).toHaveLength(2);
  await render({ ...a, visible: false });
  await render(a);
  vi.advanceTimersByTime(59_999);
  await focus();
  expect(api.signs).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await focus();
  expect(api.signs).toHaveBeenCalledTimes(2);
  await render({ ...a, session: { ...a.session, busy: true } });
  expect(container.textContent).toBe("");
  vi.advanceTimersByTime(120_000);
  await focus();
  expect(api.signs).toHaveBeenCalledTimes(2);
  await render(a);
  expect(api.signs).toHaveBeenCalledTimes(3);
  vi.advanceTimersByTime(120_000);
  expect(api.signs).toHaveBeenCalledTimes(3);
});

it("does no reads in hidden, busy, remote, Mono, side, inbox, worker or habit panes", async () => {
  const base = chat("/skipped");
  const mono = chat("/mono");
  saveMonoSessionId(starterMonoId(GRAFT_MONO)!, mono.session.id);
  const habit = chat("/habit");
  markHabitRun(habit.session.id, "run");
  await render(
    mono,
    habit,
    chat("remote://host/repo"),
    { ...base, remote: true },
    { ...base, visible: false },
    { ...base, onOpenMono: undefined },
    ...[
      { busy: true },
      { runtimeBusy: true },
      { ephemeral: true },
      { inboxAsk: {} as NonNullable<typeof base.session.inboxAsk> },
      { orchestrationLeadId: "lead" },
      { worktreeRemoved: true },
      { habitDelegation: { runtimeMode: "supervised" as const, clientOnly: true } },
    ].map((props) => ({ ...base, session: { ...base.session, ...props } })),
  );
  clearHabitRun(habit.session.id);
  act(() => saveMonosEnabled(false));
  await render(base);
  await focus();
  expect(api.policy).not.toHaveBeenCalled();
  expect(api.signs).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
});

it("checks both real paths, fails closed and checks again before handing a project to a Mono", async () => {
  const base = chat("/public");
  await render(
    { place: "home", project: "/private/repo", onOpenMono: open },
    { ...base, session: { ...base.session, worktreeCwd: "/alias" } },
  );
  expect(api.signs).not.toHaveBeenCalled();
  expect(api.trees).not.toHaveBeenCalled();
  api.policy.mockRejectedValueOnce(new Error("unavailable"));
  await render(base);
  expect(container.textContent).toBe("");
  await focus();
  const button = container.querySelector("button")!;
  api.policy.mockResolvedValue(JSON.stringify({ clientFolders: ["/public"] }));
  await act(async () => button.click());
  expect(open).not.toHaveBeenCalled();
  expect(findMono(starterMonoId(GRAFT_MONO)!)?.projects).toEqual([]);
  expect(container.textContent).toBe("");
  api.policy.mockResolvedValue(null);
  await act(async () => api.changed());
  expect(container.textContent).toContain("Ask Git Fixer");
  api.policy.mockResolvedValue(JSON.stringify({ clientFolders: ["/public"] }));
  await act(async () => api.changed());
  expect(container.textContent).toBe("");
});

it("looks again after Git changes and before handing over", async () => {
  const base = chat("/moving");
  await render(base);
  expect(container.textContent).toContain("Ask Git Fixer");
  api.signs.mockResolvedValue(clear);
  await act(async () => container.querySelector("button")!.click());
  expect(open).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
  api.signs.mockReset().mockResolvedValue(conflict);
  await act(async () => {
    notifyGitChanged();
    notifyGitChanged();
    await vi.advanceTimersByTimeAsync(1000);
  });
  expect(api.signs).toHaveBeenCalledTimes(1);
  expect(container.textContent).toContain("Ask Git Fixer");
});

it("keeps the offer and the Mono's projects when the Mono never opened", async () => {
  await render(chat("/elsewhere"));
  open.mockResolvedValueOnce(false);
  await act(async () => container.querySelector("button")!.click());
  expect(open).toHaveBeenCalledOnce();
  expect(findMono(starterMonoId(GRAFT_MONO)!)?.projects).toEqual([]);
  expect(readMonoSnoozes()).toEqual({});
  expect(container.textContent).toContain("Ask Git Fixer");
});

it("shows one quiet, dismissible row and shares the 14 day snooze across checkouts", async () => {
  const base = chat("/repo");
  await render({ ...base, session: { ...base.session, worktreeCwd: "/linked" } }, base);
  expect(api.signs).toHaveBeenCalledWith("/linked");
  const row = container.querySelector('[role="status"]')!;
  expect(row.getAttribute("data-mono-suggestion")).toBe("conflict");
  expect(row.querySelector("svg.pixel-mascot")).toBeTruthy();
  expect(row.textContent).toContain("Ask Git Fixer");
  await act(async () =>
    row.querySelector<HTMLButtonElement>('[aria-label="Hide this suggestion"]')!.click(),
  );
  expect(container.textContent).toBe("");
  expect(readMonoSnoozes()).toEqual({ "conflict|/repo": Date.now() + 14 * day });
  expect(open).not.toHaveBeenCalled();
});

it("debounces typing, keeps the latest prompt without rendering again, and never sends", async () => {
  api.signs.mockResolvedValue(clear);
  const base = chat("/audit");
  const source = base.session.id;
  const id = starterMonoId(AUDITOR_MONO)!;
  setComposerDraft("target", "Unfinished");
  open.mockImplementation((_id, prompt) => draftMonoSuggestion("target", prompt));
  await render({ ...base, session: { ...base.session, worktreeCwd: "/side" } });
  function type(text: string) {
    setComposerDraft(source, text);
    draftChanged();
  }
  renders.mockClear();
  type("review file");
  act(() => vi.advanceTimersByTime(400));
  type("audit");
  act(() => vi.advanceTimersByTime(399));
  expect(renders).not.toHaveBeenCalled();
  act(() => vi.advanceTimersByTime(1));
  expect(renders).toHaveBeenCalledTimes(1);
  type("audit everything");
  act(() => vi.advanceTimersByTime(400));
  expect(renders).toHaveBeenCalledTimes(1);
  expect(open).not.toHaveBeenCalled();
  type("audit everything now");
  await act(async () => container.querySelector("button")!.click());
  expect(open).toHaveBeenCalledWith(id, "audit everything now\n\nProject: /side");
  expect(getComposerDraft("target")).toBe(
    "Unfinished\naudit everything now\n\nProject: /side",
  );
  expect(getComposerDraft(source)).toBe("audit everything now");
  expect(findMono(id)?.projects).toEqual(["/audit"]);
  expect(readMonoSnoozes()).toEqual({ "audit|/audit": Date.now() + day });
  clearComposerDraft("target");
  clearComposerDraft(source);
});

it("puts the offer first in Ready to start and closes home only on click", async () => {
  openProjectHome("/home-click");
  await act(async () =>
    root.render(<ProjectHomeHost onOpenMono={open} onOpenSession={vi.fn()} />),
  );
  const ready = document.querySelector("[data-project-home-ready]")!;
  const row = ready.querySelector("[data-mono-suggestion]")!;
  expect(row.previousElementSibling).toBeNull();
  expect(open).not.toHaveBeenCalled();
  await act(async () => row.querySelector("button")!.click());
  expect(open).toHaveBeenCalledWith(
    starterMonoId(GRAFT_MONO),
    "Fix this conflict in /home-click.",
  );
  expect(document.querySelector("[data-project-home]")).toBeNull();
});

it("counts only eligible worktrees on home open without holding back the other signs", async () => {
  const home = {
    place: "home" as const,
    project: "/home-project",
    onOpenMono: open,
    liveSessions: [newSession("codex", "/live")],
  };
  const tree = {
    isMain: false,
    locked: false,
    missing: false,
    prunable: false,
    path: "/tree",
    head: "",
    branch: null,
    dirty: false,
    unpushed: 0,
    sessionIds: [],
  };
  const worktrees = [
    tree,
    tree,
    tree,
    { ...tree, missing: true, dirty: null },
    { ...tree, prunable: true, unpushed: null },
    { ...tree, isMain: true },
    { ...tree, locked: true, missing: true },
    { ...tree, dirty: true },
    { ...tree, unpushed: 1 },
    { ...tree, dirty: null },
    { ...tree, unpushed: null },
    { ...tree, sessionIds: ["in-use"] },
    { ...tree, path: "/live" },
  ];
  let finish!: (value: { worktrees: Worktree[] }) => void;
  api.trees.mockReturnValueOnce(
    new Promise((resolve) => {
      finish = resolve;
    }),
  );
  await render(chat("/home-project"));
  expect(api.trees).not.toHaveBeenCalled();
  await render(home);
  expect(api.trees).toHaveBeenCalledWith(home.project, "all");
  expect(container.textContent).toContain("Merge conflict");
  await act(async () => container.querySelectorAll("button")[1].click());
  await act(async () => finish({ worktrees }));
  expect(container.textContent).toContain("5 old worktrees");
  await render();
  vi.advanceTimersByTime(599_999);
  await render(home);
  expect(api.trees).toHaveBeenCalledTimes(1);
  vi.advanceTimersByTime(1);
  await focus();
  expect(api.trees).toHaveBeenCalledTimes(1);
  await render();
  await render(home);
  expect(api.trees).toHaveBeenCalledTimes(2);
});

it("does not bring back worktrees that were gone when it was clicked", async () => {
  const gone = { isMain: false, locked: false, missing: true, path: "/gone" };
  api.signs.mockResolvedValue(clear);
  api.trees.mockResolvedValueOnce({ worktrees: Array(5).fill(gone) });
  await render({ place: "home", project: "/stray-project", onOpenMono: open });
  expect(container.textContent).toContain("5 old worktrees");
  await act(async () => container.querySelectorAll("button")[0].click());
  expect(open).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
  vi.advanceTimersByTime(61_000);
  await focus();
  expect(container.textContent).toBe("");
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import { useProjectWorktrees } from "./useProjectWorktrees";

const mocks = vi.hoisted(() => ({
  listWorktrees: vi.fn(),
  listeners: new Set<() => void>(),
}));
vi.mock("../model/worktrees", () => ({ listWorktrees: mocks.listWorktrees }));
vi.mock("../../../platform/tauri/fs", () => ({
  subscribeGitChanged: (listener: () => void) => {
    mocks.listeners.add(listener);
    return () => mocks.listeners.delete(listener);
  },
}));
(globalThis as Record<string, unknown>).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | undefined;
afterEach(() => act(() => root?.unmount()));

const list = (dirty: boolean | null) => ({
  worktrees: [{ path: "/repo", branch: "main", dirty }],
  defaultRoot: "/worktrees",
});

it("shares reads within each status mode and keeps their results separate", async () => {
  let seen: unknown[] = [];
  function Worktrees() {
    seen = [
      useProjectWorktrees("/repo").data,
      useProjectWorktrees("/repo", true, "all").data,
      useProjectWorktrees("/repo").data,
    ];
    return null;
  }
  mocks.listWorktrees.mockImplementation(async (_: string, status?: string) =>
    list(status === "all" ? true : null),
  );
  root = createRoot(document.createElement("div"));
  await act(async () => root!.render(createElement(Worktrees)));
  expect(mocks.listWorktrees).toHaveBeenCalledTimes(2);
  expect(seen).toEqual([list(null), list(true), list(null)]);
  await act(async () => mocks.listeners.forEach((listener) => listener()));
  expect(mocks.listWorktrees).toHaveBeenCalledTimes(4);
});

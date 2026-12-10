// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const turnCalls: { ids: readonly string[] | undefined; key?: number }[] = [];
const contributionCalls: { key?: number }[] = [];

vi.mock("../hooks/useMonoContributions", async (original) => ({
  ...(await original<object>()),
  useMonoTurnTimes: (ids?: readonly string[], key?: number) => {
    turnCalls.push({ ids, key });
    return undefined;
  },
  useMonoContributions: (_m: string, _ids: readonly string[], key?: number) => {
    contributionCalls.push({ key });
    return undefined;
  },
}));
vi.mock("../model/monoHabits", async (original) => ({
  ...(await original<object>()),
  loadHabits: async () => [],
}));
vi.mock("./MonoChangesView", () => ({ MonoChangesView: () => null }));

import { MonoOverview } from "./MonoOverview";
import { notifyMonoTranscriptSaved } from "../../sessions/data/sessionStore";
import { forgetPastChat, rememberPastChat } from "../model/monoPastChats";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  turnCalls.length = 0;
  contributionCalls.length = 0;
  localStorage.clear();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function mount() {
  await act(async () =>
    root.render(
      createElement(MonoOverview, {
        open: true,
        monoId: "mono-1",
        cwd: "/home",
        agent: { name: "B", mascot: "cat", color: "#9c9", projects: [] },
        state: { status: "idle" },
        launches: [],
        sessions: [],
        documents: [],
        tab: "sessions",
        onTabChange: vi.fn(),
        onOpenSession: vi.fn(),
        onOpenDocument: vi.fn(),
        onClose: vi.fn(),
      } as never),
    ),
  );
}

it("looks for commits again once a Mono transcript save finishes", async () => {
  await mount();
  const before = contributionCalls.at(-1)!.key;
  await act(async () => notifyMonoTranscriptSaved());
  expect(contributionCalls.at(-1)!.key).not.toBe(before);
  expect(turnCalls.at(-1)!.key).not.toBe(before);
});

it("drops a deleted past chat from the session lists while mounted", async () => {
  rememberPastChat("mono-1", { id: "old1", at: 1 } as never);
  await mount();
  expect(turnCalls.at(-1)!.ids).toContain("old1");
  await act(async () => forgetPastChat("mono-1", "old1"));
  expect(turnCalls.at(-1)!.ids).not.toContain("old1");
});

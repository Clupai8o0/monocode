// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { PrEvent } from "../data/prWatchApi";
import { resetPrSettle } from "../model/prSettle";
import { offerPrSettle } from "../model/prSettleQueue";
import { resetArchiveUndo, archiveUndoSnapshot } from "../../tidy/model/archiveUndo";
import { usePrSettle } from "./usePrSettle";

const api = vi.hoisted(() => ({
  prWatchTake: vi.fn(),
  peekSession: vi.fn(),
  listSessionsByProject: vi.fn(),
  worktreeMergedCheck: vi.fn(),
}));

vi.mock("../data/prWatchApi", () => ({ prWatchTake: api.prWatchTake }));
vi.mock("../../sessions/data/sessionStore", async (original) => ({
  ...(await original<typeof import("../../sessions/data/sessionStore")>()),
  peekSession: api.peekSession,
  listSessionsByProject: api.listSessionsByProject,
}));
vi.mock("../../../platform/tauri/worktreeTidy", () => ({
  worktreeMergedCheck: api.worktreeMergedCheck,
}));

const merged: PrEvent = {
  sessionId: "chat",
  kind: "merged",
  repo: "acme/widgets",
  number: 7,
  title: "Fix the card",
  url: "https://github.com/acme/widgets/pull/7",
  head: "a".repeat(40),
  text: "",
};

let root: Root;
let held = false;
const archive = vi.fn();

function Host() {
  usePrSettle({ held: () => held, archive });
  return null;
}

async function settled() {
  await act(async () => {
    for (let turn = 0; turn < 10; turn += 1) {
      await Promise.resolve();
    }
  });
}

beforeEach(async () => {
  (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
  held = false;
  resetPrSettle();
  resetArchiveUndo();
  for (const fn of [...Object.values(api), archive]) {
    fn.mockReset();
  }
  api.prWatchTake.mockResolvedValue(merged);
  api.peekSession.mockResolvedValue({
    id: "chat",
    cwd: "/repo",
    worktreeCwd: "/wt/a",
    mergeTarget: "main",
  });
  api.listSessionsByProject.mockResolvedValue([
    { id: "chat", title: "Fix the card", cwd: "/repo", worktreeCwd: "/wt/a", updatedAt: 5 },
  ]);
  api.worktreeMergedCheck.mockResolvedValue({ removable: true, reason: null });
  archive.mockResolvedValue(true);
  root = createRoot(document.createElement("div"));
  await act(async () => {
    root.render(createElement(Host));
  });
});

afterEach(async () => {
  await act(async () => {
    root.unmount();
  });
  resetArchiveUndo();
});

it("archives the chat of a merged pull request, with the pull request's proof", async () => {
  offerPrSettle(merged);
  await settled();
  expect(api.worktreeMergedCheck).toHaveBeenCalledWith({
    cwd: "/repo",
    path: "/wt/a",
    mergeTarget: "main",
  });
  expect(archive).toHaveBeenCalledTimes(1);
  expect(archive.mock.calls[0]?.[0]).toBe("chat");
  expect(archive.mock.calls[0]?.[1]).toMatchObject({ quiet: true, mergedByPr: true });
  expect(api.prWatchTake).toHaveBeenCalledWith("chat", "merged");
  expect(archiveUndoSnapshot()?.label).toBe("PR #7 merged: chat archived");
});

it("leaves a held chat and its event alone, reading held fresh each time", async () => {
  held = true;
  offerPrSettle(merged);
  await settled();
  expect(archive).not.toHaveBeenCalled();
  expect(api.prWatchTake).not.toHaveBeenCalled();
  held = false;
  offerPrSettle(merged);
  await settled();
  expect(archive).toHaveBeenCalledTimes(1);
});

it("stops listening when it unmounts", async () => {
  await act(async () => {
    root.unmount();
  });
  offerPrSettle(merged);
  await settled();
  expect(archive).not.toHaveBeenCalled();
  root = createRoot(document.createElement("div"));
});

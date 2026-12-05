// @vitest-environment happy-dom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TurnSummary } from "../model/turnHistory";
import { TurnChangesChip } from "./TurnChangesChip";
import {
  resetSessionTurnsForTest,
  TurnToolsContext,
  useSessionTurns,
} from "./useSessionTurns";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

let container: HTMLDivElement;
let root: Root;

const turn = (
  turnId: string,
  extra: Partial<TurnSummary> = {},
): TurnSummary => ({
  turnId,
  startedAt: 1,
  finishedAt: 2,
  cwd: "/repo",
  head: "abc",
  files: 3,
  additions: 40,
  deletions: 2,
  error: null,
  active: false,
  rewindable: true,
  ...extra,
});

function Harness({ busy, children }: { busy: boolean; children: ReactNode }) {
  const { turns } = useSessionTurns("chat-1", busy);
  return createElement(
    TurnToolsContext.Provider,
    { value: { sessionId: "chat-1", busy, turns } },
    children,
  );
}

async function render(busy: boolean, turnIds: string[]) {
  await act(async () => {
    root.render(
      createElement(
        Harness,
        { busy },
        ...turnIds.map((id) =>
          createElement(TurnChangesChip, { key: id, turnId: id }),
        ),
      ),
    );
  });
  // Let the shared load land.
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  resetSessionTurnsForTest();
  invoke.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("TurnChangesChip", () => {
  it("shows the turn's file count and line counts", async () => {
    invoke.mockResolvedValue([turn("t1")]);
    await render(false, ["t1"]);
    expect(invoke).toHaveBeenCalledWith("session_checkpoint_turns", {
      sessionId: "chat-1",
    });
    const chip = container.querySelector("[data-turn-changes='t1']");
    expect(chip?.textContent).toBe("3 files+40−2");
    expect(chip?.querySelector("[data-turn-changes-files]")?.textContent).toBe(
      "3 files",
    );
  });

  it("shows nothing for a turn with no files or one still running", async () => {
    invoke.mockResolvedValue([
      turn("empty", { files: 0, additions: 0, deletions: 0 }),
      turn("live", { active: true }),
    ]);
    await render(false, ["empty", "live", "unknown"]);
    expect(container.querySelector("[data-turn-changes]")).toBeNull();
  });

  it("shares one load between every chip in the chat", async () => {
    invoke.mockResolvedValue([turn("t1"), turn("t2", { files: 1 })]);
    await render(false, ["t1", "t2"]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(container.querySelectorAll("[data-turn-changes]")).toHaveLength(2);
    expect(
      container.querySelector(
        "[data-turn-changes='t2'] [data-turn-changes-files]",
      )?.textContent,
    ).toBe("1 file");
  });

  it("reloads when the chat goes from busy to idle", async () => {
    invoke.mockResolvedValue([turn("t1", { active: true })]);
    await render(true, ["t1"]);
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(container.querySelector("[data-turn-changes]")).toBeNull();

    invoke.mockResolvedValue([turn("t1")]);
    await render(false, ["t1"]);
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-turn-changes='t1']")).not.toBeNull();
  });

  it("reloads when this chat's review changes", async () => {
    invoke.mockResolvedValue([]);
    await render(false, ["t1"]);
    expect(container.querySelector("[data-turn-changes]")).toBeNull();
    invoke.mockResolvedValue([turn("t1")]);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("monocode-review-changed", { detail: "other-chat" }),
      );
      await Promise.resolve();
    });
    expect(invoke).toHaveBeenCalledTimes(1);
    await act(async () => {
      window.dispatchEvent(
        new CustomEvent("monocode-review-changed", { detail: "chat-1" }),
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(invoke).toHaveBeenCalledTimes(2);
    expect(container.querySelector("[data-turn-changes='t1']")).not.toBeNull();
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { MonoContributions } from "../model/monoContributions";
import {
  clearMonoContributionsCache,
  useMonoContributions,
} from "./useMonoContributions";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

let container: HTMLDivElement;
let root: Root;

function Harness({
  monoId,
  sessionIds,
  refreshKey,
}: {
  monoId: string;
  sessionIds: readonly string[];
  refreshKey?: number;
}) {
  const data = useMonoContributions(monoId, sessionIds, refreshKey);
  return createElement(
    "output",
    { "data-count": data?.contributions.length ?? -1 },
    data ? JSON.stringify(data) : "empty",
  );
}

beforeEach(() => {
  clearMonoContributionsCache();
  invoke.mockReset();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  clearMonoContributionsCache();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("reads on mount and refreshKey changes without setting any interval", async () => {
  const intervalSpy = vi.spyOn(window, "setInterval");
  const sample: MonoContributions = {
    contributions: [
      {
        sessionId: "s1",
        kind: "commit",
        reference: "abc",
        at: 1000,
        additions: 5,
        deletions: 1,
      },
    ],
    sessions: [{ id: "s1", updatedAt: 1000 }],
  };
  invoke.mockResolvedValue(sample);

  await act(async () =>
    root.render(
      createElement(Harness, {
        monoId: "mono-1",
        sessionIds: ["s2", "s1"],
        refreshKey: 1,
      }),
    ),
  );

  expect(intervalSpy).not.toHaveBeenCalled();
  expect(invoke).toHaveBeenCalledTimes(1);
  expect(invoke).toHaveBeenCalledWith("mono_contributions", {
    sessionIds: ["s1", "s2"],
  });
  expect(container.querySelector("output")?.getAttribute("data-count")).toBe(
    "1",
  );

  await act(async () =>
    root.render(
      createElement(Harness, {
        monoId: "mono-1",
        sessionIds: ["s2", "s1"],
        refreshKey: 2,
      }),
    ),
  );
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(intervalSpy).not.toHaveBeenCalled();
});

it("shows the cached result immediately when reopened", async () => {
  const sample: MonoContributions = {
    contributions: [
      {
        sessionId: "s1",
        kind: "merged",
        reference: "acme/app#4",
        at: 2000,
        additions: 0,
        deletions: 0,
      },
    ],
    sessions: [{ id: "s1", updatedAt: 2000 }],
  };
  invoke.mockResolvedValueOnce(sample);

  await act(async () =>
    root.render(
      createElement(Harness, {
        monoId: "mono-1",
        sessionIds: ["s1"],
        refreshKey: 1,
      }),
    ),
  );
  expect(container.querySelector("output")?.getAttribute("data-count")).toBe(
    "1",
  );

  // Unmount and remount while the refresh request is still pending.
  act(() => root.render(null));
  invoke.mockImplementationOnce(() => new Promise(() => {}));

  await act(async () =>
    root.render(
      createElement(Harness, {
        monoId: "mono-1",
        sessionIds: ["s1"],
        refreshKey: 1,
      }),
    ),
  );
  expect(container.querySelector("output")?.getAttribute("data-count")).toBe(
    "1",
  );
});

it("falls back silently to turns only when mono_contributions rejects", async () => {
  invoke.mockRejectedValue(new Error("command not ready"));

  await act(async () =>
    root.render(
      createElement(Harness, {
        monoId: "mono-1",
        sessionIds: ["s1"],
        refreshKey: 1,
      }),
    ),
  );

  expect(container.textContent).toBe("empty");
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { NeedsItem } from "./needsYou";
import { publishNeedsItems, useProjectNeedsItems } from "./projectNeeds";

afterEach(() => {
  publishNeedsItems([]);
  vi.unstubAllGlobals();
});

it("matches project aliases in order and keeps unchanged snapshots across publishes", () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const first: NeedsItem = {
    key: "s|approval|4",
    sessionId: "s",
    projectPath: "C:\\Repo",
    kind: "approval",
    requestId: 4,
  };
  const second: NeedsItem = {
    ...first,
    key: "s|limit",
    kind: "limit",
    projectPath: "c:/repo/",
  };
  const other = {
    ...first,
    projectPath: "/other",
    sessionId: "t",
    key: "t|approval|4",
  };
  let rows: readonly NeedsItem[] = [];
  let others: readonly NeedsItem[] = [];
  function Probe() {
    rows = useProjectNeedsItems("C:/repo");
    others = useProjectNeedsItems("/other");
    return null;
  }
  try {
    act(() => root.render(createElement(Probe)));
    const empty = rows;
    act(() => publishNeedsItems([first, other, second]));
    expect(rows).toEqual([first, second]);
    expect(others).toEqual([other]);
    const snapshot = rows;
    act(() => publishNeedsItems([{ ...first }, { ...second }]));
    expect(rows).toBe(snapshot);
    expect(others).toHaveLength(0);
    act(() => publishNeedsItems([second, first]));
    expect(rows).toEqual([second, first]);
    act(() => publishNeedsItems([]));
    expect(rows).toBe(empty);
  } finally {
    act(() => root.unmount());
  }
});

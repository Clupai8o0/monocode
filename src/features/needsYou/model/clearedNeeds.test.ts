import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  clearedNeeds,
  clearNeeds,
  keepClearedNeeds,
  resetClearedNeedsForTest,
  subscribeClearedNeeds,
  withoutCleared,
} from "./clearedNeeds";
import type { NeedsItem, NeedsKind } from "./needsYou";

const item = (kind: NeedsKind, key: string): NeedsItem => ({
  key,
  kind,
  sessionId: key.split("|")[0],
  projectPath: "/p",
});

describe("clearing the bell's list", () => {
  beforeEach(() => resetClearedNeedsForTest());

  it("clears failed, limit and held cases, and leaves requests an agent waits on", () => {
    const items = [
      item("approval", "a|approval|1"),
      item("question", "b|question|2"),
      item("failed", "c|failed|10"),
      item("limit", "d|limit"),
      item("held", "e|held|quit"),
    ];
    clearNeeds(items);
    expect(withoutCleared(items, clearedNeeds()).map((i) => i.kind)).toEqual([
      "approval",
      "question",
    ]);
  });

  it("forgets a cleared case once it ends, so the next one shows again", () => {
    const held = item("held", "e|held|paused");
    clearNeeds([held]);
    expect(withoutCleared([held], clearedNeeds())).toEqual([]);
    keepClearedNeeds(new Set(["e|held|paused"]));
    expect(withoutCleared([held], clearedNeeds())).toEqual([]);
    keepClearedNeeds(new Set());
    expect(withoutCleared([held], clearedNeeds())).toEqual([held]);
  });

  it("tells its listeners only when something changed", () => {
    const listener = vi.fn();
    const stop = subscribeClearedNeeds(listener);
    clearNeeds([item("approval", "a|approval|1")]);
    expect(listener).not.toHaveBeenCalled();
    clearNeeds([item("held", "e|held|quit")]);
    clearNeeds([item("held", "e|held|quit")]);
    expect(listener).toHaveBeenCalledTimes(1);
    keepClearedNeeds(new Set(["e|held|quit"]));
    expect(listener).toHaveBeenCalledTimes(1);
    stop();
  });

  it("hands back the same list when nothing is cleared", () => {
    const items = [item("held", "e|held|quit")];
    expect(withoutCleared(items, clearedNeeds())).toBe(items);
  });
});

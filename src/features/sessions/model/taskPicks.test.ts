// @vitest-environment happy-dom
import type { Element, Root } from "hast";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  blockPicks,
  pickKey,
  rehypeTaskLabels,
  resetTaskPicks,
  setTaskPick,
  subscribeTaskPicks,
  TASK_PICKS_KEY,
} from "./taskPicks";

beforeEach(() => {
  localStorage.clear();
  resetTaskPicks();
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  localStorage.clear();
  resetTaskPicks();
});

describe("pickKey", () => {
  it("formats markdown block, occurrence, and label", () => {
    expect(pickKey(2, 0, "Ship feature")).toBe("2.0 Ship feature");
    expect(pickKey(0, 3, "Run tests")).toBe("0.3 Run tests");
  });
});

describe("taskPicks store", () => {
  it("persists picks and keeps another window's ticks on write", () => {
    const k1 = pickKey(0, 0, "First task");
    const k2 = pickKey(0, 1, "Second task");

    setTaskPick("block-1", k1, true);
    expect(blockPicks("block-1")).toEqual({ [k1]: "ticked" });

    // Simulate another window updating storage before this window writes again.
    localStorage.setItem(
      TASK_PICKS_KEY,
      JSON.stringify({
        "block-1": { [k1]: "ticked" },
        "block-other": { [k2]: "ticked" },
      }),
    );

    setTaskPick("block-1", k1, false);
    expect(blockPicks("block-1")).toEqual({ [k1]: "off" });
    expect(blockPicks("block-other")).toEqual({ [k2]: "ticked" });
  });

  it("caps stored blocks at 200 and drops least recently changed", () => {
    const key = pickKey(0, 0, "Item");
    for (let i = 0; i < 205; i++) {
      setTaskPick(`b-${i}`, key, true);
    }

    const stored = JSON.parse(
      localStorage.getItem(TASK_PICKS_KEY) ?? "{}",
    ) as Record<string, Record<string, string>>;
    expect(Object.keys(stored)).toHaveLength(200);
    expect(stored["b-0"]).toBeUndefined();
    expect(stored["b-4"]).toBeUndefined();
    expect(stored["b-5"]).toEqual({ [key]: "ticked" });
    expect(stored["b-204"]).toEqual({ [key]: "ticked" });

    // Touch b-5 so it becomes most recently changed, then add one more block.
    setTaskPick("b-5", key, false);
    setTaskPick("b-205", key, true);

    const updated = JSON.parse(
      localStorage.getItem(TASK_PICKS_KEY) ?? "{}",
    ) as Record<string, Record<string, string>>;
    expect(Object.keys(updated)).toHaveLength(200);
    expect(updated["b-5"]).toEqual({ [key]: "off" });
    expect(updated["b-6"]).toBeUndefined();
    expect(updated["b-205"]).toEqual({ [key]: "ticked" });
  });

  it("notifies subscribers on local writes and window storage events", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeTaskPicks(listener);
    const key = pickKey(0, 0, "Sync me");

    setTaskPick("b-1", key, true);
    expect(listener).toHaveBeenCalledTimes(1);

    const nextJson = JSON.stringify({ "b-2": { [key]: "ticked" } });
    localStorage.setItem(TASK_PICKS_KEY, nextJson);
    window.dispatchEvent(
      new StorageEvent("storage", {
        key: TASK_PICKS_KEY,
        newValue: nextJson,
      }),
    );
    expect(listener).toHaveBeenCalledTimes(2);
    expect(blockPicks("b-2")).toEqual({ [key]: "ticked" });

    // Unrelated storage key is ignored.
    window.dispatchEvent(
      new StorageEvent("storage", { key: "other.key", newValue: "1" }),
    );
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    window.dispatchEvent(
      new StorageEvent("storage", { key: TASK_PICKS_KEY, newValue: "{}" }),
    );
    expect(listener).toHaveBeenCalledTimes(2);
  });

  it("falls back to memory and stops reading storage after a write failure", () => {
    const key = pickKey(0, 0, "Keep in memory");
    const setItemSpy = vi.fn(() => {
      throw new Error("QuotaExceededError");
    });
    const getItemSpy = vi.fn(() => null);
    vi.stubGlobal("localStorage", {
      getItem: getItemSpy,
      setItem: setItemSpy,
      removeItem: () => undefined,
      clear: () => undefined,
    });

    setTaskPick("b-mem", key, true);
    expect(setItemSpy).toHaveBeenCalled();
    expect(blockPicks("b-mem")).toEqual({ [key]: "ticked" });

    getItemSpy.mockClear();
    setItemSpy.mockClear();

    // Subsequent reads and writes stay in memory without touching storage again.
    setTaskPick("b-mem", key, false);
    expect(blockPicks("b-mem")).toEqual({ [key]: "off" });
    expect(getItemSpy).not.toHaveBeenCalled();
    expect(setItemSpy).not.toHaveBeenCalled();
  });
});

describe("rehypeTaskLabels", () => {
  function checkboxInput(): Element {
    return {
      type: "element",
      tagName: "input",
      properties: { type: "checkbox", disabled: true },
      children: [],
    };
  }

  it("labels direct and paragraph-wrapped task checkboxes, excludes nested lists, and tracks occurrences", () => {
    const firstInput = checkboxInput();
    const nestedInput = checkboxInput();
    const duplicateInput = checkboxInput();
    const blankInput = checkboxInput();

    const tree: Root = {
      type: "root",
      children: [
        {
          type: "element",
          tagName: "ul",
          properties: { className: ["contains-task-list"] },
          children: [
            {
              type: "element",
              tagName: "li",
              properties: { className: ["task-list-item"] },
              children: [
                firstInput,
                { type: "text", value: "  Ship   " },
                {
                  type: "element",
                  tagName: "strong",
                  properties: {},
                  children: [{ type: "text", value: "feature\nnow" }],
                },
                {
                  type: "element",
                  tagName: "ul",
                  properties: { className: ["contains-task-list"] },
                  children: [
                    {
                      type: "element",
                      tagName: "li",
                      properties: { className: ["task-list-item"] },
                      children: [
                        nestedInput,
                        { type: "text", value: " Nested subtask " },
                      ],
                    },
                  ],
                },
              ],
            },
            {
              type: "element",
              tagName: "li",
              properties: { className: ["task-list-item"] },
              children: [
                {
                  type: "element",
                  tagName: "p",
                  properties: {},
                  children: [
                    duplicateInput,
                    { type: "text", value: " Ship feature now" },
                  ],
                },
              ],
            },
            {
              type: "element",
              tagName: "li",
              properties: { className: ["task-list-item"] },
              children: [blankInput, { type: "text", value: "   \n  " }],
            },
          ],
        },
      ],
    };

    rehypeTaskLabels()(tree);

    expect(firstInput.properties?.dataTaskLabel).toBe("Ship feature now");
    expect(firstInput.properties?.dataTaskOccurrence).toBe("0");

    expect(nestedInput.properties?.dataTaskLabel).toBe("Nested subtask");
    expect(nestedInput.properties?.dataTaskOccurrence).toBe("0");

    expect(duplicateInput.properties?.dataTaskLabel).toBe("Ship feature now");
    expect(duplicateInput.properties?.dataTaskOccurrence).toBe("1");

    expect(blankInput.properties?.dataTaskLabel).toBeUndefined();
    expect(blankInput.properties?.dataTaskOccurrence).toBeUndefined();
  });
});

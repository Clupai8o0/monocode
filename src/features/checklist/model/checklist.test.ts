import { describe, expect, it } from "vitest";
import {
  EMPTY_CHECKLIST,
  applyChecklistOp,
  checklistFromOps,
  isChecklistToolName,
  sanitizeChecklistOp,
  toggleChecklistItem,
  type Checklist,
  type ChecklistOp,
} from "./checklist";

const empty: Checklist = { title: "Checklist", items: [] };

function fold(...ops: Record<string, unknown>[]): Checklist {
  return ops.reduce<Checklist>((list, op) => applyChecklistOp(list, op), empty);
}

describe("checklist tool name", () => {
  it("matches only the mod's own tool", () => {
    expect(isChecklistToolName("mcp__side-checklist__checklist")).toBe(true);
    expect(isChecklistToolName("checklist")).toBe(false);
    expect(isChecklistToolName("mcp__other__checklist")).toBe(false);
    expect(isChecklistToolName("TodoWrite")).toBe(false);
  });
});

describe("checklist fold", () => {
  const set = {
    action: "set",
    title: "Swap",
    items: [
      { text: "Quit the app", who: "Sam", by: "now" },
      "Reply closed",
      { text: "Check logs", done: true },
    ],
  };

  it("set replaces the list and keeps who, by and done", () => {
    expect(fold(set)).toEqual({
      title: "Swap",
      items: [
        { text: "Quit the app", done: false, who: "Sam", by: "now" },
        { text: "Reply closed", done: false },
        { text: "Check logs", done: true },
      ],
    });
  });

  it("set without a title keeps the current one", () => {
    expect(fold(set, { action: "set", items: ["Only"] }).title).toBe("Swap");
  });

  it("keeps the original checklist when a replacement contains no usable steps", () => {
    const list = fold(set);
    for (const items of [[null, {}], [], [" ", { text: "" }]]) {
      expect(applyChecklistOp(list, { action: "set", title: "Bad", items })).toBe(list);
    }
    expect(fold(set, { action: "set", items: [null, "Valid"] }).items).toEqual([
      { text: "Valid", done: false },
    ]);
  });

  it("add appends, check and uncheck toggle by 1-based number", () => {
    const list = fold(
      set,
      { action: "add", items: ["Fourth"] },
      { action: "check", numbers: [1, 4] },
      { action: "uncheck", number: 3 },
    );
    expect(list.items.map((item) => [item.text, item.done])).toEqual([
      ["Quit the app", true],
      ["Reply closed", false],
      ["Check logs", false],
      ["Fourth", true],
    ]);
  });

  it("accepts numeric strings in numbers", () => {
    const list = fold(set, { action: "check", numbers: ["1", "2"] });
    expect(list.items[0].done).toBe(true);
    expect(list.items[1].done).toBe(true);
    expect(fold(set, { action: "uncheck", number: "3" }).items[2].done).toBe(false);
  });

  it("remove drops every numbered step against the list as it was", () => {
    const list = fold(set, { action: "remove", numbers: [1, 3] });
    expect(list.items.map((item) => item.text)).toEqual(["Reply closed"]);
  });

  it("ignores out-of-range numbers and unknown actions, like the mod", () => {
    const before = fold(set);
    expect(fold(set, { action: "check", numbers: [9] })).toEqual(before);
    expect(fold(set, { action: "check", numbers: [] })).toEqual(before);
    expect(fold(set, { action: "check", numbers: [1.5] })).toEqual(before);
    expect(fold(set, { action: "shuffle" })).toEqual(before);
  });

  it("clear empties the list and resets the title", () => {
    expect(fold(set, { action: "clear" })).toEqual(empty);
  });

  it("records by on check and uncheck when by is passed", () => {
    const list = fold(set);
    const checked = applyChecklistOp(list, { action: "check", numbers: [2] }, "agent");
    expect(checked.items[1]).toMatchObject({ done: true, by: "agent" });
    const unchecked = applyChecklistOp(checked, { action: "uncheck", number: 2 }, "agent");
    expect(unchecked.items[1]).toMatchObject({ done: false });
    expect(unchecked.items[1].by).toBeUndefined();
  });

  it("rebuilds from ops in order", () => {
    expect(
      checklistFromOps([
        { action: "set", title: "Deploy", items: ["A", "B"] },
        { action: "check", numbers: [1] },
      ]).items.map((item) => item.done),
    ).toEqual([true, false]);
  });
});

describe("toggleChecklistItem", () => {
  it("flips one step for the user and records by", () => {
    const list = fold({ action: "set", items: ["One", "Two"] });
    const toggled = toggleChecklistItem(list, 1, "user");
    expect(toggled.items[1]).toMatchObject({ done: true, by: "user" });
    expect(toggleChecklistItem(toggled, 1, "user").items[1]).toMatchObject({
      done: false,
    });
    expect(toggleChecklistItem(list, 9, "user")).toBe(list);
  });
});

describe("sanitizeChecklistOp", () => {
  it("keeps only the fields the fold reads", () => {
    expect(
      sanitizeChecklistOp({ action: "check", numbers: [1], junk: "x" }),
    ).toEqual({ action: "check", numbers: [1] });
    expect(sanitizeChecklistOp({ numbers: [1] })).toBeUndefined();
    expect(sanitizeChecklistOp("set")).toBeUndefined();
  });
});

describe("EMPTY_CHECKLIST", () => {
  it("is the default starting shape", () => {
    expect(EMPTY_CHECKLIST).toEqual({ title: "Checklist", items: [] });
  });

  it("keeps the list when set has no items, and caps at 200 steps", () => {
    const list = fold({ action: "set", items: ["One"] });
    expect(applyChecklistOp(list, { action: "set" } as ChecklistOp).items).toHaveLength(1);
    const many = Array.from({ length: 205 }, (_, n) => `s${n}`);
    expect(applyChecklistOp(list, { action: "set", items: many }).items).toHaveLength(200);
  });
});

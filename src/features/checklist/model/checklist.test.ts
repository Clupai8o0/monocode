import { describe, expect, it } from "vitest";
import {
  EMPTY_CHECKLIST,
  applyChecklistOp,
  checklistFromOps,
  checklistOpProblem,
  checklistOwner,
  checklistView,
  isChecklistToolName,
  rankChecklistRows,
  sanitizeChecklistOp,
  toggleChecklistItem,
  type Checklist,
  type ChecklistOp,
} from "./checklist";
import { HARNESSES, HARNESS_TITLE } from "../../sessions/model/session";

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

describe("move", () => {
  const abcd = fold({ action: "set", items: ["A", "B", "C", "D"] });
  const texts = (list: Checklist) => list.items.map((item) => item.text);

  it("puts a step at the number asked for, up or down", () => {
    expect(texts(applyChecklistOp(abcd, { action: "move", number: 4, to: 1 }))).toEqual(["D", "A", "B", "C"]);
    expect(texts(applyChecklistOp(abcd, { action: "move", numbers: [1], to: 3 }))).toEqual(["B", "C", "A", "D"]);
    expect(texts(applyChecklistOp(abcd, { action: "move", number: "2", to: "4" }))).toEqual(["A", "C", "D", "B"]);
    expect(applyChecklistOp(abcd, { action: "move", number: 2, to: 2 }).items).toEqual(abcd.items);
  });

  it("moves several steps as one block, in the order named", () => {
    expect(texts(applyChecklistOp(abcd, { action: "move", numbers: [4, 2], to: 1 }))).toEqual(["D", "B", "A", "C"]);
    // A block cannot start past the steps left, so it lands at the end.
    expect(texts(applyChecklistOp(abcd, { action: "move", numbers: [1, 2], to: 4 }))).toEqual(["C", "D", "A", "B"]);
  });

  it("keeps ticks with their steps", () => {
    const ticked = applyChecklistOp(abcd, { action: "check", number: 4 }, "agent");
    const moved = applyChecklistOp(ticked, { action: "move", number: 4, to: 1 });
    expect(moved.items[0]).toEqual({ text: "D", done: true, by: "agent" });
  });

  it("leaves the list alone on a bad call", () => {
    for (const op of [
      { action: "move", number: 2 },
      { action: "move", number: 2, to: 0 },
      { action: "move", number: 2, to: 5 },
      { action: "move", number: 9, to: 1 },
      { action: "move", numbers: [2, 2], to: 1 },
      { action: "move", to: 1 },
      { action: "move", number: 2, to: 1.5 },
      // One bad number refuses the whole call: no half move.
      { action: "move", numbers: [3, 1.5], to: 1 },
      { action: "move", numbers: [3, "x"], to: 1 },
    ]) {
      expect(applyChecklistOp(abcd, op)).toBe(abcd);
    }
  });

  it("says why a move or heading call cannot apply", () => {
    expect(checklistOpProblem(abcd, { action: "move", number: 2 })).toBe('"to" must be a step number from 1 to 4.');
    expect(checklistOpProblem(abcd, { action: "move", numbers: [2, 2], to: 1 })).toBe("Name each step once.");
    expect(checklistOpProblem(abcd, { action: "move", numbers: [3, 1.5], to: 1 })).toBe('"numbers" must be step numbers from 1 to 4.');
    expect(checklistOpProblem(abcd, { action: "group", numbers: [5], group: "Ship" })).toBe('"numbers" must be step numbers from 1 to 4.');
    expect(checklistOpProblem(empty, { action: "group", numbers: [1], group: "Ship" })).toBe("The checklist has no steps yet.");
    expect(checklistOpProblem(abcd, { action: "move", number: 4, to: 1 })).toBeUndefined();
    expect(checklistOpProblem(abcd, { action: "group", numbers: [1, 1], group: "Ship" })).toBeUndefined();
    // Other actions keep their own rules.
    expect(checklistOpProblem(abcd, { action: "check", number: 9 })).toBeUndefined();
  });

  it("replaces an order the user dragged", () => {
    const dragged = rankChecklistRows(abcd, [1, 0, 2, 3]);
    const moved = applyChecklistOp(dragged, { action: "move", number: 4, to: 1 });
    expect(moved.items.every((item) => item.rank === undefined)).toBe(true);
  });
});

describe("groups", () => {
  it("reads a heading from set and add, trimmed and capped", () => {
    const list = fold(
      { action: "set", items: [{ text: "A", group: "  Setup " }, "B"] },
      { action: "add", items: [{ text: "C", group: "x".repeat(200) }, { text: "D", group: "   " }, { text: "E", group: 7 }] },
    );
    expect(list.items.map((item) => item.group)).toEqual(["Setup", undefined, "x".repeat(80), undefined, undefined]);
  });

  it("files steps under a heading and takes them out again", () => {
    const abc = fold({ action: "set", items: ["A", "B", "C"] });
    const grouped = applyChecklistOp(abc, { action: "group", numbers: [1, 3], group: "Ship" });
    expect(grouped.items.map((item) => item.group)).toEqual(["Ship", undefined, "Ship"]);
    // The steps keep their numbers: a heading only changes how they show.
    expect(grouped.items.map((item) => item.text)).toEqual(["A", "B", "C"]);
    const out = applyChecklistOp(grouped, { action: "group", number: 1, group: "" });
    expect(out.items[0]).toEqual({ text: "A", done: false });
    expect(applyChecklistOp(grouped, { action: "group", numbers: [3] }).items[2]).toEqual({ text: "C", done: false });
    expect(applyChecklistOp(abc, { action: "group", numbers: [4], group: "Ship" })).toBe(abc);
    expect(applyChecklistOp(abc, { action: "group", group: "Ship" })).toBe(abc);
  });

  it("cuts a long heading before an emoji, never through it", () => {
    const list = fold({ action: "set", items: [{ text: "A", group: `${"x".repeat(79)}🚀 launch` }] });
    expect(list.items[0].group).toBe("x".repeat(79));
    // What is kept can always be saved.
    expect(() => encodeURIComponent(list.items[0].group ?? "")).not.toThrow();
  });

  it("cuts a long heading the same way before and after a restart", () => {
    // The 80th character is a space: kept, it would be trimmed off on restore.
    const heading = `${"x".repeat(79)} yz`;
    const list = fold({ action: "set", items: [{ text: "A", group: heading }] });
    expect(list.items[0].group).toBe("x".repeat(79));
    const again = applyChecklistOp(rankChecklistRows(list, [0]), { action: "group", number: 1, group: heading });
    // Still the same heading, so the dragged place is kept.
    expect(again.items[0]).toEqual({ text: "A", done: false, group: "x".repeat(79), rank: 0 });
  });

  it("drops half characters from a heading, so it can always be saved", () => {
    for (const heading of ["\ud83d\ud83d", `${"x".repeat(78)}\ud83d\ud83d`, "Ship \udc00it", "\ud83d"]) {
      const list = fold({ action: "set", items: [{ text: "A", group: heading }] });
      const kept = list.items[0].group ?? "";
      expect(() => encodeURIComponent(kept)).not.toThrow();
      // Cutting again changes nothing: the saved copy restores the same heading.
      const again = fold({ action: "set", items: [{ text: "A", group: kept }] });
      expect(again.items[0].group ?? "").toBe(kept);
    }
    expect(fold({ action: "set", items: [{ text: "A", group: "\ud83d" }] }).items[0]).toEqual({ text: "A", done: false });
    // Whole emoji are kept.
    expect(fold({ action: "set", items: [{ text: "A", group: "Ship 🚀" }] }).items[0].group).toBe("Ship 🚀");
  });

  it("swaps half characters in a step's text, owner and the title, keeping every step", () => {
    const list = fold({
      action: "set",
      title: "Release \ud83d",
      items: [{ text: "Ship \ud83d it 🚀", who: "\udc00" }, "\ud83d"],
    });
    // Two steps in, two steps out: the agent's numbers still match.
    expect(list).toEqual({
      title: "Release \ufffd",
      items: [
        { text: "Ship \ufffd it 🚀", done: false, who: "\ufffd" },
        { text: "\ufffd", done: false },
      ],
    });
    // No half character is left in anything kept: each piece can be saved.
    const kept = [list.title, ...list.items.flatMap((item) => [item.text, item.who ?? ""])];
    for (const text of kept) expect(() => encodeURIComponent(text)).not.toThrow();
  });

  it("drops a heading call whose heading is not text", () => {
    expect(sanitizeChecklistOp({ action: "group", numbers: [1], group: 5 })).toBeUndefined();
    expect(sanitizeChecklistOp({ action: "group", numbers: [1], group: ["Ship"] })).toBeUndefined();
    // Left out, or empty: take the heading off.
    expect(sanitizeChecklistOp({ action: "group", numbers: [1] })).toEqual({ action: "group", numbers: [1] });
    expect(sanitizeChecklistOp({ action: "group", numbers: [1], group: "" })).toEqual({ action: "group", numbers: [1], group: "" });
  });

  it("refuses a heading call with a bad step number, whole", () => {
    const abc = fold({ action: "set", items: ["A", "B", "C"] });
    expect(applyChecklistOp(abc, { action: "group", numbers: [1, 1.5], group: "Ship" })).toBe(abc);
  });

  it("keeps the new fields when an op is stored", () => {
    expect(sanitizeChecklistOp({ action: "move", number: 2, to: 1, junk: 1 })).toEqual({ action: "move", number: 2, to: 1 });
    expect(sanitizeChecklistOp({ action: "group", numbers: [1], group: "Ship", to: {} })).toEqual({ action: "group", numbers: [1], group: "Ship" });
  });
});

describe("checklistOwner", () => {
  it("is the agent only when who names it", () => {
    for (const who of ["agent", "Agent", " the agent ", "Claude", "codex", "assistant"]) {
      expect(checklistOwner({ text: "x", done: false, who })).toBe("agent");
    }
    // Every harness the app runs, by id and by the name it shows, except
    // the two that are also people's names: those steps stay with the user.
    const people = ["devin", "hermes"];
    for (const id of HARNESSES.filter((one) => !people.includes(one))) {
      expect(checklistOwner({ text: "x", done: false, who: id })).toBe("agent");
      expect(checklistOwner({ text: "x", done: false, who: HARNESS_TITLE[id] })).toBe("agent");
    }
    for (const who of ["Devin", "devin", "Hermes"]) {
      expect(checklistOwner({ text: "x", done: false, who })).toBe("you");
    }
    expect(checklistOwner({ text: "x", done: false, who: "Hermes Agent" })).toBe("agent");
    for (const who of [undefined, "", "you", "me", "Priya", "agent smith"]) {
      expect(checklistOwner({ text: "x", done: false, ...(who === undefined ? {} : { who }) })).toBe("you");
    }
  });
});

describe("checklistView", () => {
  const shape = (list: Checklist) => {
    const view = checklistView(list);
    return {
      split: view.split,
      owners: view.owners.map((section) => ({
        owner: section.owner,
        count: `${section.done}/${section.total}`,
        groups: section.groups.map((group) => [group.name, ...group.rows.map((row) => row.index)]),
      })),
    };
  };

  it("is one plain list when nothing is grouped or the agent's", () => {
    const list = fold({ action: "set", items: ["A", { text: "B", done: true }] });
    expect(shape(list)).toEqual({ split: false, owners: [{ owner: "you", count: "1/2", groups: [["", 0, 1]] }] });
  });

  it("shows the user's steps first, apart from the agent's", () => {
    const list = fold({
      action: "set",
      items: [
        { text: "Run build", who: "agent", done: true },
        { text: "Approve", who: "you" },
        { text: "Deploy", who: "agent" },
        "Tell the team",
      ],
    });
    expect(shape(list)).toEqual({
      split: true,
      owners: [
        { owner: "you", count: "0/2", groups: [["", 1, 3]] },
        { owner: "agent", count: "1/2", groups: [["", 0, 2]] },
      ],
    });
    // All the agent's: no split, nothing to tell apart.
    const onlyAgent = fold({ action: "set", items: [{ text: "Run build", who: "agent" }] });
    expect(shape(onlyAgent).split).toBe(false);
    expect(shape(onlyAgent).owners[0].owner).toBe("agent");
  });

  it("shows steps with no heading first, then headings in the order they first appear", () => {
    const list = fold({
      action: "set",
      items: [
        { text: "A", group: "Setup" },
        "B",
        { text: "C", group: "Ship" },
        { text: "D", group: "Setup" },
        "E",
      ],
    });
    expect(shape(list).owners[0].groups).toEqual([
      ["", 1, 4],
      ["Setup", 0, 3],
      ["Ship", 2],
    ]);
  });

  it("gives every row its own key, also for steps with the same text", () => {
    const list = fold({ action: "set", items: ["Same", "Same", "Other"] });
    const keys = checklistView(list).owners[0].groups[0].rows.map((row) => row.key);
    expect(new Set(keys).size).toBe(3);
    // A key follows its step through a tick, so the row is not rebuilt.
    const ticked = applyChecklistOp(list, { action: "check", number: 2 });
    expect(checklistView(ticked).owners[0].groups[0].rows.map((row) => row.key)).toEqual(keys);
  });
});

describe("rankChecklistRows", () => {
  const abcd = fold({ action: "set", items: ["A", "B", { text: "C", group: "Ship" }, "D"] });
  const shown = (list: Checklist) =>
    checklistView(list).owners[0].groups.map((group) => group.rows.map((row) => row.item.text));

  it("changes how one heading's steps show, not their numbers", () => {
    const dragged = rankChecklistRows(abcd, [3, 0, 1]);
    expect(shown(dragged)).toEqual([["D", "A", "B"], ["C"]]);
    expect(dragged.items.map((item) => item.text)).toEqual(["A", "B", "C", "D"]);
    // The agent's step 4 is still "D".
    const ticked = applyChecklistOp(dragged, { action: "check", number: 4 }, "agent");
    expect(ticked.items[3]).toMatchObject({ text: "D", done: true });
    expect(shown(ticked)).toEqual([["D", "A", "B"], ["C"]]);
  });

  it("puts steps added later after the dragged ones", () => {
    const dragged = rankChecklistRows(abcd, [3, 1, 0]);
    const added = applyChecklistOp(dragged, { action: "add", items: ["E"] });
    expect(shown(added)).toEqual([["D", "B", "A", "E"], ["C"]]);
    const removed = applyChecklistOp(added, { action: "remove", number: 2 });
    expect(shown(removed)).toEqual([["D", "A", "E"], ["C"]]);
  });

  it("keeps the dragged order of steps the agent files where they already are", () => {
    const ship = fold({ action: "set", items: ["A", "B", "C", "D"].map((text) => ({ text, group: text === "D" ? "" : "Ship" })) });
    const dragged = rankChecklistRows(ship, [2, 1, 0]);
    // The agent files D under Ship by naming every Ship step again.
    const filed = applyChecklistOp(dragged, { action: "group", numbers: [1, 2, 3, 4], group: "Ship" });
    expect(shown(filed)).toEqual([["C", "B", "A", "D"]]);
  });

  it("drops a step's dragged place when the agent files it elsewhere", () => {
    const dragged = rankChecklistRows(abcd, [3, 1, 0]);
    const filed = applyChecklistOp(dragged, { action: "group", number: 4, group: "Ship" });
    expect(filed.items[3]).toEqual({ text: "D", done: false, group: "Ship" });
    expect(shown(filed)).toEqual([["B", "A"], ["C", "D"]]);
  });

  it("ignores an order that is not a set of real places", () => {
    for (const order of [[], [0, 0], [0, 9], [-1, 0], [0.5, 1]]) {
      expect(rankChecklistRows(abcd, order)).toBe(abcd);
    }
  });
});

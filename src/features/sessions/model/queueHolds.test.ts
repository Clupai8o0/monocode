import { describe, expect, it } from "vitest";
import {
  COVERS_NEW,
  STICKY,
  USER_RELEASABLE,
  canSendNow,
  coversNew,
  firstFree,
  fromLegacy,
  heldIds,
  holdOwner,
  isHeld,
  legacyReason,
  prune,
  reduceHolds,
  userPaused,
  type HoldEvent,
  type HoldOwner,
  type QueueHold,
  type QueueHolds,
} from "./queueHolds";

const owners: readonly HoldOwner[] = [
  "user",
  "stop",
  "failure",
  "quit",
  "handoff",
  "continue",
];

function hold(
  owner: HoldOwner,
  ids: readonly string[],
  seq = 1,
  key: string = owner,
): QueueHold {
  return { owner, key, ids, seq };
}

function frozenHolds(holds: QueueHolds): QueueHolds {
  return Object.freeze(
    holds.map((entry) =>
      Object.freeze({
        ...entry,
        ids: Object.freeze([...entry.ids]),
      }),
    ),
  );
}

describe("queue hold policies", () => {
  it.each([
    ["user", false, false, true],
    ["stop", false, false, true],
    ["failure", false, false, true],
    ["quit", false, false, true],
    ["handoff", true, true, false],
    ["continue", true, true, false],
  ] as const)("defines %s policy", (owner, covers, sticky, releasable) => {
    expect(COVERS_NEW[owner]).toBe(covers);
    expect(STICKY[owner]).toBe(sticky);
    expect(USER_RELEASABLE.includes(owner)).toBe(releasable);
  });
});

describe("reduceHolds", () => {
  it.each([
    { seqs: [], expected: 1 },
    { seqs: [0], expected: 1 },
    { seqs: [-2, -5], expected: -1 },
    { seqs: [9, 2, 5], expected: 10 },
  ])("takes the next seq after $seqs", ({ seqs, expected }) => {
    const input = seqs.map((seq, index) =>
      hold("stop", ["a"], seq, String(index)),
    );
    const result = reduceHolds(input, {
      type: "hold",
      owner: "user",
      ids: ["b"],
    });
    expect(result[result.length - 1].seq).toBe(expected);
  });

  it.each(owners)(
    "takes a %s hold with unique ids and a default key",
    (owner) => {
      expect(
        reduceHolds([], { type: "hold", owner, ids: ["b", "a", "b"] }),
      ).toEqual([hold(owner, ["b", "a"])]);
    },
  );

  it.each(owners)("handles an empty %s hold", (owner) => {
    const input = [hold("failure", ["a"], 4)];
    const result = reduceHolds(input, { type: "hold", owner, ids: [] });
    expect(result).toEqual(
      STICKY[owner] ? [...input, hold(owner, [], 5)] : input,
    );
    const existing = [hold(owner, ["a"], 4)];
    expect(reduceHolds(existing, { type: "hold", owner, ids: [] })).toEqual([
      hold(owner, ["a"], STICKY[owner] ? 5 : 4),
    ]);
  });

  it.each([
    { key: undefined, expected: "user" },
    { key: "custom", expected: "custom" },
    { key: "", expected: "" },
  ])(
    "unions ids and bumps the maximum seq for key '$expected'",
    ({ key, expected }) => {
      const input = [
        hold("user", ["b", "a"], 2, expected),
        hold("stop", ["z"], 9),
      ];
      expect(
        reduceHolds(input, {
          type: "hold",
          owner: "user",
          key,
          ids: ["a", "c", "c"],
        }),
      ).toEqual([hold("user", ["b", "a", "c"], 10, expected), input[1]]);
    },
  );

  it.each([
    { owner: "user", key: "other" },
    { owner: "handoff", key: "user" },
  ] satisfies { owner: HoldOwner; key: string }[])(
    "keeps $owner/$key independent from user/user",
    ({ owner, key }) => {
      const input = [hold("user", ["a"], 7)];
      expect(
        reduceHolds(input, { type: "hold", owner, key, ids: ["b"] }),
      ).toEqual([...input, hold(owner, ["b"], 8, key)]);
    },
  );

  it.each([
    { owner: "user", key: undefined, removed: "user" },
    { owner: "user", key: "custom", removed: "custom" },
    { owner: "user", key: "", removed: "" },
    { owner: "stop", key: "custom", removed: undefined },
    { owner: "user", key: "missing", removed: undefined },
  ] satisfies { owner: HoldOwner; key?: string; removed?: string }[])(
    "releases only the matching $owner/$key hold",
    ({ owner, key, removed }) => {
      const input = [
        hold("user", ["a"], 1),
        hold("user", ["b"], 2, "custom"),
        hold("user", ["c"], 3, ""),
        hold("handoff", ["a"], 4, "custom"),
      ];
      expect(reduceHolds(input, { type: "release", owner, key })).toEqual(
        input.filter((entry) => entry.owner !== owner || entry.key !== removed),
      );
    },
  );

  it.each(owners)("resume applies to all keys for %s", (owner) => {
    const input = [hold(owner, ["a"]), hold(owner, ["b"], 2, "custom")];
    expect(reduceHolds(input, { type: "resume" })).toEqual(
      USER_RELEASABLE.includes(owner) ? [] : input,
    );
  });

  it.each(owners)(
    "adds rows according to the %s policy without bumping seq",
    (owner) => {
      const input = [hold(owner, ["a"], 7, "custom")];
      const result = reduceHolds(input, { type: "added", id: "b" });
      expect(result).toEqual([
        hold(owner, COVERS_NEW[owner] ? ["a", "b"] : ["a"], 7, "custom"),
      ]);
      expect(reduceHolds(result, { type: "added", id: "b" })).toEqual(result);
    },
  );

  it.each(["added", "left"] as const)(
    "applies %s to every matching hold",
    (type) => {
      const input = [
        hold("user", ["a"], 1),
        hold("handoff", ["a"], 2, "launch-1"),
        hold("handoff", ["a"], 3, "launch-2"),
        hold("continue", ["a"], 4),
        hold("stop", ["a"], 5),
      ];
      expect(
        reduceHolds(input, { type, id: type === "added" ? "b" : "a" }),
      ).toEqual(
        type === "added"
          ? [
              hold("user", ["a"], 1),
              hold("handoff", ["a", "b"], 2, "launch-1"),
              hold("handoff", ["a", "b"], 3, "launch-2"),
              hold("continue", ["a", "b"], 4),
              hold("stop", ["a"], 5),
            ]
          : [
              hold("handoff", [], 2, "launch-1"),
              hold("handoff", [], 3, "launch-2"),
              hold("continue", [], 4),
            ],
      );
    },
  );

  it.each(owners)(
    "drops departed ids and handles an empty %s hold",
    (owner) => {
      const input = [hold(owner, ["a", "b"], 7)];
      const remaining = reduceHolds(input, { type: "left", id: "a" });
      expect(remaining).toEqual([hold(owner, ["b"], 7)]);
      expect(reduceHolds(remaining, { type: "left", id: "b" })).toEqual(
        STICKY[owner] ? [hold(owner, [], 7)] : [],
      );
      expect(reduceHolds(input, { type: "left", id: "missing" })).toEqual(
        input,
      );
    },
  );

  it.each(["handoff", "continue"] as const)(
    "keeps an emptied %s hold covering later rows",
    (owner) => {
      const empty = reduceHolds([hold(owner, ["a"])], {
        type: "left",
        id: "a",
      });
      expect(reduceHolds(empty, { type: "added", id: "b" })).toEqual([
        hold(owner, ["b"]),
      ]);
    },
  );

  it.each([
    { name: "empty list", input: [], expected: [] },
    {
      name: "no app holds",
      input: [hold("user", ["a"], 3), hold("quit", ["b"], 7)],
      expected: [hold("user", ["a"], 3), hold("quit", ["b"], 7)],
    },
    {
      name: "only empty app holds",
      input: [hold("handoff", [], 5), hold("continue", [], 9)],
      expected: [],
    },
    {
      name: "all app keys and an existing quit hold",
      input: [
        hold("quit", ["q", "a"], 2),
        hold("handoff", ["a", "b"], 9, "launch-1"),
        hold("continue", ["c", "b"], 3),
        hold("handoff", ["d"], 8, "launch-2"),
        hold("user", ["u"], 6),
        hold("stop", ["s"], 4),
        hold("failure", ["f"], 5),
      ],
      expected: [
        hold("quit", ["q", "a", "b", "c", "d"], 10),
        hold("user", ["u"], 6),
        hold("stop", ["s"], 4),
        hold("failure", ["f"], 5),
      ],
    },
    {
      name: "app holds without a quit hold",
      input: [hold("continue", ["a"], 7), hold("stop", ["b"], 3)],
      expected: [hold("stop", ["b"], 3), hold("quit", ["a"], 8)],
    },
    {
      name: "empty app hold merged with an existing quit hold",
      input: [hold("quit", ["a"], 2), hold("continue", [], 7)],
      expected: [hold("quit", ["a"], 8)],
    },
    {
      name: "custom quit keys kept alongside the restored quit hold",
      input: [hold("quit", ["q"], 2, "custom"), hold("handoff", ["a"], 7)],
      expected: [hold("quit", ["q"], 2, "custom"), hold("quit", ["a"], 8)],
    },
  ] satisfies { name: string; input: QueueHolds; expected: QueueHolds }[])(
    "restores $name",
    ({ input, expected }) => {
      const result = reduceHolds(input, { type: "restore" });
      expect(result).toEqual(expected);
      expect(reduceHolds(result, { type: "restore" })).toEqual(result);
      // After a restart only the user's own holds remain, and none covers new rows.
      expect(coversNew(result)).toBe(false);
    },
  );
});

describe("queue hold queries", () => {
  it.each([
    { name: "empty", holds: [], id: "a", held: false, send: true },
    ...owners.map((owner) => ({
      name: owner,
      holds: [hold(owner, ["a"])],
      id: "a",
      held: true,
      send: owner !== "handoff",
    })),
    {
      name: "uncovered row",
      holds: [hold("handoff", ["a"])],
      id: "b",
      held: false,
      send: true,
    },
    {
      name: "empty row id",
      holds: [hold("handoff", [""])],
      id: "",
      held: true,
      send: false,
    },
    {
      name: "overlapping holds",
      holds: [hold("user", ["a"]), hold("handoff", ["a"])],
      id: "a",
      held: true,
      send: false,
    },
  ])("checks coverage and Send now for $name", ({ holds, id, held, send }) => {
    expect(isHeld(holds, id)).toBe(held);
    expect(canSendNow(holds, id)).toBe(send);
  });

  it.each([
    { holds: [], expected: [] },
    {
      holds: [
        hold("quit", ["c", "b", "c"], 8),
        hold("user", ["b", "a"], 2),
        hold("stop", ["d", "a"], 5),
      ],
      expected: ["b", "a", "d", "c"],
    },
    { holds: [hold("continue", [], 1), hold("stop", [""], 1)], expected: [""] },
  ])("collects unique ids in seq order: $expected", ({ holds, expected }) => {
    expect(heldIds(holds)).toEqual(expected);
  });

  it.each([
    { name: "empty", holds: [], covers: false, paused: false },
    ...owners.map((owner) => ({
      name: owner,
      holds: [hold(owner, ["a"])],
      covers: COVERS_NEW[owner],
      paused: owner === "user",
    })),
    {
      name: "empty app hold",
      holds: [hold("continue", [])],
      covers: true,
      paused: false,
    },
    {
      name: "custom user key",
      holds: [hold("user", ["a"], 1, "custom")],
      covers: false,
      paused: true,
    },
  ])(
    "reports pause and new-row coverage for $name",
    ({ holds, covers, paused }) => {
      expect(coversNew(holds)).toBe(covers);
      expect(userPaused(holds)).toBe(paused);
    },
  );

  it.each([
    { name: "no holds", holds: [], waiting: ["a"], expected: undefined },
    {
      name: "no waiting rows",
      holds: [hold("user", ["a"])],
      waiting: [],
      expected: undefined,
    },
    {
      name: "uncovered rows",
      holds: [hold("user", ["a"])],
      waiting: ["b"],
      expected: undefined,
    },
    {
      name: "empty sticky hold",
      holds: [hold("continue", [])],
      waiting: ["a"],
      expected: undefined,
    },
    {
      name: "user priority",
      holds: [hold("user", ["a"], 1), hold("handoff", ["b"], 9)],
      waiting: ["a", "b"],
      expected: "user",
    },
    {
      name: "irrelevant user hold",
      holds: [hold("user", ["z"], 9), hold("stop", ["a"], 2)],
      waiting: ["a"],
      expected: "stop",
    },
    {
      name: "max seq despite array order",
      holds: [hold("failure", ["a"], 8), hold("quit", ["a"], 3)],
      waiting: ["a"],
      expected: "failure",
    },
    {
      name: "irrelevant latest hold",
      holds: [hold("continue", ["z"], 9), hold("handoff", ["a"], 2)],
      waiting: ["a"],
      expected: "handoff",
    },
  ] satisfies {
    name: string;
    holds: QueueHolds;
    waiting: string[];
    expected: HoldOwner | undefined;
  }[])("chooses the banner owner for $name", ({ holds, waiting, expected }) => {
    expect(holdOwner(holds, waiting)).toBe(expected);
  });

  it.each([
    { holds: [], queue: [], expected: undefined },
    { holds: [], queue: ["b", "a"], expected: "b" },
    { holds: [hold("stop", ["a"])], queue: ["a", "b", "c"], expected: "b" },
    {
      holds: [hold("stop", ["a"]), hold("continue", ["b"])],
      queue: ["a", "b"],
      expected: undefined,
    },
    { holds: [hold("continue", [])], queue: ["a"], expected: "a" },
    { holds: [], queue: ["", "a"], expected: "" },
  ])("finds the first free row in $queue", ({ holds, queue, expected }) => {
    expect(firstFree(holds, queue)).toBe(expected);
  });
});

describe("prune", () => {
  it.each(owners)(
    "prune keeps sticky empty holds and drops empty non-sticky ones: %s",
    (owner) => {
      const input = [hold(owner, ["a", "b"], 4)];
      expect(prune(input, ["b", "new", "b"])).toEqual([hold(owner, ["b"], 4)]);
      expect(prune(input, [])).toEqual(
        STICKY[owner] ? [hold(owner, [], 4)] : [],
      );
    },
  );

  it.each(["handoff", "continue"] as const)(
    "prune preserves the %s operation after its rows leave",
    (owner) => {
      let holds = reduceHolds([], { type: "hold", owner, ids: ["a"] });
      holds = reduceHolds(holds, {
        type: "hold",
        owner: "failure",
        ids: ["a"],
      });
      holds = prune(holds, ["b"]);
      expect(holds).toEqual([hold(owner, [])]);
      expect(isHeld(holds, "a")).toBe(false);
      expect(firstFree(holds, ["b"])).toBe("b");
      expect(holdOwner(holds, ["b"])).toBeUndefined();
      holds = reduceHolds(holds, { type: "added", id: "b" });
      expect(isHeld(holds, "b")).toBe(true);
      expect(firstFree(holds, ["b"])).toBeUndefined();
      expect(holdOwner(holds, ["b"])).toBe(owner);
    },
  );

  it.each([
    { holds: [], waiting: [] },
    { holds: [hold("stop", ["a"])], waiting: ["b", "a"] },
    { holds: [hold("handoff", [])], waiting: [] },
    { holds: [hold("continue", []), hold("user", ["a"])], waiting: ["a"] },
  ])(
    "returns the original array when no holds change",
    ({ holds, waiting }) => {
      expect(prune(holds, waiting)).toBe(holds);
    },
  );

  it.each(["user", "stop", "failure", "quit"] as const)(
    "removes an already-empty %s hold",
    (owner) => {
      const input = [hold(owner, [])];
      expect(prune(input, [])).toEqual([]);
    },
  );
});

describe("legacy queue holds", () => {
  it.each([
    ["paused", "user"],
    ["stopped", "stop"],
    ["failed", "failure"],
    ["quit", "quit"],
    ["moving", "quit"],
    [undefined, "quit"],
  ] as const)("imports %s as %s", (reason, owner) => {
    expect(fromLegacy(["b", "a", "b"], reason)).toEqual([
      hold(owner, ["b", "a"]),
    ]);
    expect(fromLegacy([], reason)).toEqual([]);
    expect(fromLegacy(undefined, reason)).toEqual([]);
  });

  it.each([
    ["user", "paused"],
    ["stop", "stopped"],
    ["failure", "failed"],
    ["quit", "quit"],
    ["handoff", "moving"],
    ["continue", "moving"],
  ] as const)("exports %s as %s", (owner, expected) => {
    expect(legacyReason(owner)).toBe(expected);
  });
});

type Step = readonly [
  event: HoldEvent,
  queue: readonly string[],
  held: readonly string[],
  owner: HoldOwner | undefined,
  free: string | undefined,
];

describe("queue hold event sequences", () => {
  it.each([
    {
      name: "user pause during a handoff launch survives the handoff release",
      steps: [
        [
          { type: "hold", owner: "handoff", ids: ["a"] },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "hold", owner: "user", ids: ["a"] },
          ["a"],
          ["a"],
          "user",
          undefined,
        ],
        [
          { type: "release", owner: "handoff" },
          ["a"],
          ["a"],
          "user",
          undefined,
        ],
      ],
      remaining: 1,
    },
    {
      name: "a failure hold on one row does not become a pause of the next",
      steps: [
        [
          { type: "hold", owner: "failure", ids: ["a"] },
          ["a", "b"],
          ["a"],
          "failure",
          "b",
        ],
        [
          { type: "hold", owner: "handoff", ids: ["a", "b"] },
          ["a", "b"],
          ["a", "b"],
          "handoff",
          undefined,
        ],
        [{ type: "left", id: "a" }, ["b"], ["b"], "handoff", undefined],
        [{ type: "release", owner: "handoff" }, ["b"], [], undefined, "b"],
      ],
      remaining: 0,
    },
    {
      name: "rows added during a continue hold are covered",
      steps: [
        [
          { type: "hold", owner: "continue", ids: [] },
          [],
          [],
          undefined,
          undefined,
        ],
        [{ type: "added", id: "c" }, ["c"], ["c"], "continue", undefined],
        [
          { type: "added", id: "d" },
          ["c", "d"],
          ["c", "d"],
          "continue",
          undefined,
        ],
        [
          { type: "release", owner: "continue" },
          ["c", "d"],
          [],
          undefined,
          "c",
        ],
      ],
      remaining: 0,
    },
    ...(["continue", "handoff"] as const).map((owner) => ({
      name: `release on abort frees the queue: ${owner}`,
      steps: [
        [{ type: "hold", owner, ids: ["a"] }, ["a"], ["a"], owner, undefined],
        [{ type: "release", owner }, ["a"], [], undefined, "a"],
      ] satisfies Step[],
      remaining: 0,
    })),
    {
      name: "resume never releases an app hold",
      steps: [
        [
          { type: "hold", owner: "handoff", ids: ["a"] },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "hold", owner: "failure", ids: ["a"] },
          ["a"],
          ["a"],
          "failure",
          undefined,
        ],
        [{ type: "resume" }, ["a"], ["a"], "handoff", undefined],
        [{ type: "release", owner: "handoff" }, ["a"], [], undefined, "a"],
      ],
      remaining: 0,
    },
    {
      name: "stop does not cover new rows",
      steps: [
        [
          { type: "hold", owner: "stop", ids: ["a"] },
          ["a"],
          ["a"],
          "stop",
          undefined,
        ],
        [{ type: "added", id: "b" }, ["a", "b"], ["a"], "stop", "b"],
      ],
      remaining: 1,
    },
    ...owners.map((owner) => ({
      name: `send now is blocked only by handoff: ${owner}`,
      steps: [
        [{ type: "hold", owner, ids: ["a"] }, ["a"], ["a"], owner, undefined],
      ] satisfies Step[],
      remaining: 1,
    })),
    {
      name: "restore turns app holds into quit",
      steps: [
        [
          { type: "hold", owner: "continue", ids: ["a"] },
          ["a"],
          ["a"],
          "continue",
          undefined,
        ],
        [{ type: "restore" }, ["a"], ["a"], "quit", undefined],
        [{ type: "added", id: "b" }, ["a", "b"], ["a"], "quit", "b"],
        [{ type: "resume" }, ["a", "b"], [], undefined, "a"],
      ],
      remaining: 0,
    },
    {
      name: "a release by the wrong owner or key does nothing",
      steps: [
        [
          { type: "hold", owner: "handoff", key: "launch", ids: ["a"] },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "release", owner: "continue", key: "launch" },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "release", owner: "handoff" },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "release", owner: "handoff", key: "wrong" },
          ["a"],
          ["a"],
          "handoff",
          undefined,
        ],
        [
          { type: "release", owner: "handoff", key: "launch" },
          ["a"],
          [],
          undefined,
          "a",
        ],
      ],
      remaining: 0,
    },
  ] satisfies { name: string; steps: Step[]; remaining: number }[])(
    "$name",
    ({ steps, remaining }: { steps: readonly Step[]; remaining: number }) => {
      let holds: QueueHolds = [];
      for (const [event, queue, held, owner, free] of steps) {
        const input = frozenHolds(holds);
        const before = structuredClone(input);
        holds = reduceHolds(input, event);
        for (const id of queue) {
          expect(isHeld(holds, id)).toBe(held.includes(id));
          expect(canSendNow(holds, id)).toBe(
            !holds.some(
              (entry) => entry.owner === "handoff" && entry.ids.includes(id),
            ),
          );
        }
        expect(holdOwner(holds, queue)).toBe(owner);
        expect(firstFree(holds, queue)).toBe(free);
        expect(input).toEqual(before);
      }
      expect(holds).toHaveLength(remaining);
    },
  );
});

describe("queue hold immutability", () => {
  it.each([
    { type: "hold", owner: "handoff", ids: ["b", "c"] },
    { type: "hold", owner: "user", ids: [] },
    { type: "release", owner: "user" },
    { type: "release", owner: "stop", key: "missing" },
    { type: "resume" },
    { type: "added", id: "c" },
    { type: "added", id: "a" },
    { type: "left", id: "a" },
    { type: "left", id: "missing" },
    { type: "restore" },
  ] satisfies HoldEvent[])("does not mutate inputs for $type", (event) => {
    const input = frozenHolds([
      hold("handoff", ["a"], 8),
      hold("user", ["a", "b"], 3),
    ]);
    const before = structuredClone(input);
    const eventBefore = structuredClone(event);
    if (event.type === "hold") {
      Object.freeze(event.ids);
    }
    Object.freeze(event);
    const result = reduceHolds(input, event);
    expect(input).toEqual(before);
    expect(event).toEqual(eventBefore);
    expect(result).not.toBe(input);
    expect(Object.isFrozen(result)).toBe(false);
    for (const entry of result) {
      expect(Object.getPrototypeOf(entry)).toBe(Object.prototype);
      expect(Object.isFrozen(entry)).toBe(false);
      expect(Object.isFrozen(entry.ids)).toBe(false);
    }
  });

  it.each([
    ["prune", (holds: QueueHolds, ids: readonly string[]) => prune(holds, ids)],
    ["isHeld", (holds: QueueHolds) => isHeld(holds, "a")],
    ["heldIds", (holds: QueueHolds) => heldIds(holds)],
    ["coversNew", (holds: QueueHolds) => coversNew(holds)],
    ["userPaused", (holds: QueueHolds) => userPaused(holds)],
    [
      "holdOwner",
      (holds: QueueHolds, ids: readonly string[]) => holdOwner(holds, ids),
    ],
    ["canSendNow", (holds: QueueHolds) => canSendNow(holds, "a")],
    [
      "firstFree",
      (holds: QueueHolds, ids: readonly string[]) => firstFree(holds, ids),
    ],
  ] as const)("%s does not mutate holds or row ids", (_name, query) => {
    const input = frozenHolds([
      hold("handoff", ["a"], 9),
      hold("user", ["b"], 2),
    ]);
    const before = structuredClone(input);
    const ids = Object.freeze(["a", "c"]);
    query(input, ids);
    expect(input).toEqual(before);
    expect(ids).toEqual(["a", "c"]);
  });

  it.each(["fromLegacy", "heldIds", "prune"] as const)(
    "%s returns independent, unfrozen row arrays",
    (name) => {
      const ids = Object.freeze(["b", "a", "b"]);
      const input = frozenHolds([hold("stop", ["a", "b"], 2)]);
      if (name === "heldIds") {
        const result = heldIds(input);
        result.push("new");
        expect(heldIds(input)).toEqual(["a", "b"]);
      } else {
        const result =
          name === "fromLegacy"
            ? fromLegacy(ids, "paused")
            : prune(input, ["b"]);
        expect(Object.isFrozen(result)).toBe(false);
        expect(Object.isFrozen(result[0])).toBe(false);
        expect(Object.isFrozen(result[0].ids)).toBe(false);
        (result[0].ids as string[]).push("new");
      }
      expect(ids).toEqual(["b", "a", "b"]);
      expect(input).toEqual([hold("stop", ["a", "b"], 2)]);
    },
  );
});

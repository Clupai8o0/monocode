import { describe, expect, it } from "vitest";
import type { Block, Session } from "./session";
import {
  addHandback,
  briefText,
  captureHandback,
  handbackBlock,
  handbackFromWorker,
  parseBrief,
  type HandbackMeta,
} from "./sessionHandback";

const assistant = (text: string, id = "a"): Block => ({
  id,
  role: "assistant",
  text,
});
const user = (text: string, id = "u"): Block => ({ id, role: "user", text });

function worker(blocks: Block[], extra: Partial<Session> = {}) {
  return {
    id: "w1",
    title: "Fix the parser",
    blocks,
    ...extra,
  } as Pick<Session, "id" | "title" | "branch" | "brief" | "blocks">;
}

describe("parseBrief", () => {
  it("keeps the fields it knows, trimmed", () => {
    expect(
      parseBrief({
        goal: "  Make the parser accept tabs  ",
        files: ["src/a.ts", " src/b.ts "],
        branch: "feat/tabs",
        check: " npm test ",
      }),
    ).toEqual({
      goal: "Make the parser accept tabs",
      files: ["src/a.ts", "src/b.ts"],
      branch: "feat/tabs",
      check: "npm test",
    });
  });

  it("needs only a goal", () => {
    expect(parseBrief({ goal: "Do it" })).toEqual({ goal: "Do it" });
  });

  it("drops an empty file list", () => {
    expect(parseBrief({ goal: "Do it", files: [] })).toEqual({ goal: "Do it" });
  });

  it.each([
    [null, "brief must be an object"],
    ["text", "brief must be an object"],
    [[], "brief must be an object"],
    [{}, "brief.goal must be text under 2000 characters"],
    [{ goal: "   " }, "brief.goal must be text under 2000 characters"],
    [{ goal: "x".repeat(2001) }, "brief.goal must be text under 2000 characters"],
    [{ goal: "g", files: "a.ts" }, "brief.files must be a list of paths"],
    [{ goal: "g", files: [1] }, "brief.files must be a list of paths"],
    [{ goal: "g", files: [""] }, "brief.files must be a list of paths"],
    [
      { goal: "g", files: Array.from({ length: 51 }, (_, i) => `f${i}`) },
      "brief.files must be a list of paths",
    ],
    [{ goal: "g", branch: "has space" }, "brief.branch must be a branch name"],
    [{ goal: "g", branch: "" }, "brief.branch must be a branch name"],
    [{ goal: "g", check: "" }, "brief.check must be text under 500 characters"],
    [
      { goal: "g", check: "x".repeat(501) },
      "brief.check must be text under 500 characters",
    ],
    [{ goal: "g", owner: "me" }, "brief does not take owner"],
  ])("rejects %j", (input, message) => {
    expect(() => parseBrief(input)).toThrow(message);
  });
});

describe("briefText", () => {
  it("puts the brief card before the prompt and asks for the check line", () => {
    expect(
      briefText(
        {
          goal: "Accept tabs",
          files: ["src/a.ts", "src/b.ts"],
          branch: "feat/tabs",
          check: "npm test",
        },
        "Start with the lexer.",
      ),
    ).toBe(
      [
        "Brief",
        "Goal: Accept tabs",
        "Files: src/a.ts, src/b.ts",
        "Branch: feat/tabs",
        "Check: npm test",
        "",
        "Start with the lexer.",
        "",
        'When you finish, end your reply with a line "Check: passed" or "Check: failed" and what you ran, and a line "Risks: ..." if there are any.',
      ].join("\n"),
    );
  });

  it("leaves out lines the brief does not have", () => {
    expect(briefText({ goal: "Accept tabs" }, "Go.")).toBe(
      [
        "Brief",
        "Goal: Accept tabs",
        "",
        "Go.",
        "",
        'When you finish, end your reply with a line "Check: passed" or "Check: failed" and what you ran, and a line "Risks: ..." if there are any.',
      ].join("\n"),
    );
  });
});

describe("handbackFromWorker", () => {
  it("drops an empty branch and falls back to the brief's", () => {
    const none = handbackFromWorker(worker([user("go")], { branch: "  " }), "done", 1);
    expect(none.branch).toBeUndefined();
    const fromBrief = handbackFromWorker(
      worker([user("go")], { branch: "", brief: { goal: "g", branch: "feat/x" } }),
      "done",
      1,
    );
    expect(fromBrief.branch).toBe("feat/x");
  });

  it("does not reuse an older turn's check when this turn has no reply", () => {
    const meta = handbackFromWorker(
      worker([user("go"), assistant("Done.\nCheck: passed", "a0"), user("again", "u2")]),
      "failed",
      1000,
    );
    expect(meta.check).toBe("not reported");
    expect(meta.changed).toBeUndefined();
  });

  it("reads the check, risks and summary from the last reply", () => {
    const meta = handbackFromWorker(
      worker(
        [
          user("go"),
          assistant("Earlier reply.\n\nCheck: failed", "a0"),
          user("again", "u2"),
          assistant(
            "Lexer now accepts tabs.\nTwo tests added.\n\nMore detail here.\nCheck: passed - npm test, 12 tests\nRisks: the old fixture still uses spaces",
            "a1",
          ),
        ],
        { branch: "feat/tabs", brief: { goal: "Accept tabs", check: "npm test" } },
      ),
      "done",
      1000,
    );
    expect(meta).toEqual<HandbackMeta>({
      workerId: "w1",
      title: "Fix the parser",
      branch: "feat/tabs",
      checkName: "npm test",
      check: "passed",
      checkDetail: "npm test, 12 tests",
      changed: "Lexer now accepts tabs. Two tests added.",
      risks: "the old fixture still uses spaces",
      outcome: "done",
      at: 1000,
    });
  });

  it("takes pass and fail case-insensitively", () => {
    expect(
      handbackFromWorker(worker([assistant("Done.\ncheck: FAIL")]), "done", 1)
        .check,
    ).toBe("failed");
    expect(
      handbackFromWorker(worker([assistant("Done.\nCheck: pass")]), "done", 1)
        .check,
    ).toBe("passed");
  });

  it("says not reported when there is no check line or no reply", () => {
    const meta = handbackFromWorker(worker([user("go")]), "failed", 5);
    expect(meta).toEqual<HandbackMeta>({
      workerId: "w1",
      title: "Fix the parser",
      check: "not reported",
      outcome: "failed",
      at: 5,
    });
  });

  it("falls back to the brief's branch and drops Risks: none", () => {
    const meta = handbackFromWorker(
      worker([assistant("Did it.\nRisks: none")], {
        brief: { goal: "g", branch: "feat/b" },
      }),
      "done",
      2,
    );
    expect(meta.branch).toBe("feat/b");
    expect(meta.risks).toBeUndefined();
    expect(meta.changed).toBe("Did it.");
  });

  it("caps long text", () => {
    const meta = handbackFromWorker(
      worker([
        assistant(
          `${"c".repeat(500)}\nCheck: passed ${"d".repeat(300)}\nRisks: ${"r".repeat(400)}`,
        ),
      ]),
      "done",
      3,
    );
    expect(meta.changed).toHaveLength(400);
    expect(meta.checkDetail).toHaveLength(200);
    expect(meta.risks).toHaveLength(300);
  });

  it("names an untitled worker", () => {
    expect(
      handbackFromWorker(worker([], { title: "" }), "stopped", 4).title,
    ).toBe("Untitled session");
  });
});

it("captures each reply once even when the queue advances before delivery", () => {
  const seen = new Set<string>();
  const current = worker([user("first", "u1"), assistant("First result")]);
  const first = captureHandback(current, seen, 1);
  current.blocks.push(user("next", "u2"));
  expect(first?.changed).toBe("First result");
  expect(seen.has("w1:u2")).toBe(false);
  current.blocks.push(assistant("Second result", "a2"));
  expect(captureHandback(current, seen, 2)?.changed).toBe("Second result");
  expect(captureHandback(current, seen, 3, "failed")).toBeNull();
});

describe("addHandback", () => {
  const meta: HandbackMeta = {
    workerId: "w1",
    title: "Fix the parser",
    check: "passed",
    outcome: "done",
    at: 10,
  };

  it("makes a system block carrying the card", () => {
    expect(handbackBlock(meta, "hb1")).toEqual({
      id: "hb1",
      role: "system",
      text: "Handback from Fix the parser: check passed",
      handback: meta,
    });
  });

  it("appends once per worker turn", () => {
    const lead = { id: "lead", blocks: [user("hi")] } as unknown as Session;
    const once = addHandback(lead, meta, "hb1");
    expect(once.blocks).toHaveLength(2);
    expect(once.blocks[1].handback).toEqual(meta);
    expect(addHandback(once, meta, "hb2")).toBe(once);
    expect(addHandback(once, { ...meta, at: 11 }, "hb3").blocks).toHaveLength(3);
    expect(lead.blocks).toHaveLength(1);
  });
});

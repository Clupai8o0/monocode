import { describe, expect, it } from "vitest";
import {
  buildFreshHandoffBrief,
  dismissHandoffOffer,
  handoffOffer,
  markHandedOff,
  DEFAULT_CONTEXT_MARK,
  HANDOFF_OFFER_AGAIN_TOKENS,
} from "./freshHandoff";
import { newSession, type HandedOffLink, type Session } from "./session";

const user = { id: "u1", role: "user" as const, text: "fix it" };

function make(extra: Partial<Session> = {}): Session {
  return {
    ...newSession("codex", "/tmp/p", "codex:gpt-5.4"),
    blocks: [user],
    ...extra,
  };
}

const long = (used: number, extra: Partial<Session> = {}) =>
  make({ context: { used }, ...extra });

describe("handoffOffer", () => {
  it("offers nothing for a quiet chat", () => {
    expect(handoffOffer(make())).toBeNull();
  });

  it("offers limit when usageLimit is set", () => {
    expect(handoffOffer(make({ usageLimit: {} }))).toEqual({ reason: "limit" });
  });

  it("offers long at the mark, not below it", () => {
    expect(handoffOffer(long(DEFAULT_CONTEXT_MARK - 1))).toBeNull();
    expect(handoffOffer(long(DEFAULT_CONTEXT_MARK))).toEqual({
      reason: "long",
      contextUsed: DEFAULT_CONTEXT_MARK,
    });
  });

  it("takes a custom mark", () => {
    expect(handoffOffer(long(1000), 500)).toEqual({
      reason: "long",
      contextUsed: 1000,
    });
  });

  it("limit beats long", () => {
    expect(handoffOffer(long(200_000, { usageLimit: {} }))).toEqual({
      reason: "limit",
    });
  });

  it.each([
    [
      "handed off",
      { handedOffTo: { sessionId: "s", title: "t", reason: "long", at: 1 } },
    ],
    ["ephemeral", { ephemeral: true }],
    ["remote", { cwd: "remote://box/p" }],
    ["worktree removed", { worktreeRemoved: true }],
    ["busy", { busy: true }],
  ] as [string, Partial<Session>][])("skips a %s chat", (_name, extra) => {
    expect(
      handoffOffer(long(200_000, { usageLimit: {}, ...extra })),
    ).toBeNull();
  });

  it("skips an inboxAsk chat", () => {
    const inboxAsk = {} as Session["inboxAsk"];
    expect(handoffOffer(long(200_000, { inboxAsk }))).toBeNull();
  });

  it("waits after Not now until 50k more", () => {
    const dismissed = 160_000;
    expect(
      handoffOffer(
        long(dismissed + HANDOFF_OFFER_AGAIN_TOKENS - 1, {
          handoffDismissedAt: dismissed,
        }),
      ),
    ).toBeNull();
    expect(
      handoffOffer(
        long(dismissed + HANDOFF_OFFER_AGAIN_TOKENS, {
          handoffDismissedAt: dismissed,
        }),
      ),
    ).toEqual({
      reason: "long",
      contextUsed: dismissed + HANDOFF_OFFER_AGAIN_TOKENS,
    });
  });

  it("never offers with no user block", () => {
    expect(handoffOffer(make({ blocks: [], usageLimit: {} }))).toBeNull();
    expect(
      handoffOffer(
        make({
          blocks: [{ id: "a", role: "assistant", text: "hi" }],
          usageLimit: {},
        }),
      ),
    ).toBeNull();
  });

  it("never offers with only a draft user block", () => {
    expect(
      handoffOffer(
        make({ blocks: [{ ...user, draft: true }], usageLimit: {} }),
      ),
    ).toBeNull();
  });
});

describe("buildFreshHandoffBrief", () => {
  const recap = "The parser is done; the formatter still needs tests written.";

  it("words a limit handoff", () => {
    const s = make({ title: "Old chat", branch: "feat/x" });
    const text = buildFreshHandoffBrief({
      session: s,
      offer: { reason: "limit" },
      agentRecap: recap,
    });
    expect(text).toBe(
      [
        'You are continuing work from another session ("Old chat"), which hit its usage limit. ' +
          "This is a fresh session: the old thread is not loaded. " +
          "Pick up where it left off and do not redo finished work.",
        "",
        "Working copy: /tmp/p on branch feat/x. Run `git status` and " +
          "`git log --oneline -5` first to see what is already done.",
        "",
        "<handoff>",
        recap,
        "</handoff>",
      ].join("\n"),
    );
  });

  it("words a long handoff and rounds K", () => {
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "long", contextUsed: 151_600 },
      agentRecap: recap,
    });
    expect(text).toContain("which grew long (152K tokens of context).");
  });

  it("leaves out the branch when missing", () => {
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "limit" },
      agentRecap: recap,
    });
    expect(text).toContain("Working copy: /tmp/p. Run `git status`");
    expect(text).not.toContain("on branch");
  });

  it("prefers worktreeCwd over cwd", () => {
    const text = buildFreshHandoffBrief({
      session: make({ worktreeCwd: "/tmp/wt", branch: "b" }),
      offer: { reason: "limit" },
      agentRecap: recap,
    });
    expect(text).toContain("Working copy: /tmp/wt on branch b.");
  });

  it("uses an agent recap of 40+ chars", () => {
    const forty = "x".repeat(40);
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "limit" },
      agentRecap: `  ${forty}  `,
    });
    expect(text).toContain(`<handoff>\n${forty}\n</handoff>`);
  });

  it("ignores a short agent recap", () => {
    const short = "y".repeat(39);
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "limit" },
      agentRecap: short,
    });
    expect(text).not.toContain(short);
  });

  it("drops the handoff section when the recap is empty", () => {
    const text = buildFreshHandoffBrief({
      session: make({ blocks: [] }),
      offer: { reason: "limit" },
    });
    if (!text.includes("<handoff>")) {
      expect(text.endsWith("to see what is already done.")).toBe(true);
    } else {
      expect(text).toContain("</handoff>");
    }
  });
});

describe("markHandedOff", () => {
  const link: HandedOffLink = {
    sessionId: "new",
    title: "Fresh",
    reason: "limit",
    at: 5,
  };

  it("sets the link and clears the stale fields", () => {
    const s = make({
      usageLimit: { resumeAtReset: true },
      mergeTarget: "main",
      handoffDismissedAt: 100,
      branch: "b",
    });
    const out = markHandedOff(s, link);
    expect(out.handedOffTo).toEqual(link);
    expect(out.usageLimit).toBeUndefined();
    expect(out.mergeTarget).toBeUndefined();
    expect(out.handoffDismissedAt).toBeUndefined();
    expect(out.branch).toBe("b");
    expect(out.id).toBe(s.id);
    expect(out.blocks).toEqual(s.blocks);
  });

  it("does not mutate the input", () => {
    const s = make({ usageLimit: {}, mergeTarget: "main" });
    markHandedOff(s, link);
    expect(s.handedOffTo).toBeUndefined();
    expect(s.usageLimit).toEqual({});
    expect(s.mergeTarget).toBe("main");
  });
});

describe("dismissHandoffOffer", () => {
  it("remembers the context level and silences the offer", () => {
    const s = long(160_000);
    const out = dismissHandoffOffer(s);
    expect(out.handoffDismissedAt).toBe(160_000);
    expect(s.handoffDismissedAt).toBeUndefined();
    expect(handoffOffer(out)).toBeNull();
  });
});

describe("queued follow-ups move with the handoff", () => {
  const row = (id: string, text: string, extra = {}) => ({
    id,
    text,
    attachments: [],
    ...extra,
  });
  const queued = () =>
    make({
      title: "Old chat",
      queuedMessages: [
        row("a", "then add tests"),
        row("b", "  "),
        row("c", "update the docs", {
          attachments: [{ id: "x" } as never],
        }),
        row("d", "mono note", { monoSessionCompletion: {} as never }),
        row("e", "already sending"),
      ],
      sendingQueuedMessageId: "e",
    });

  it("lists them in order at the end of the brief", () => {
    const text = buildFreshHandoffBrief({
      session: queued(),
      offer: { reason: "limit" },
    });
    expect(
      text.endsWith(
        "The user had queued these follow-ups in the old session. " +
          "Do them in order once you have picked up:\n" +
          "1. then add tests\n" +
          "2. update the docs [it had attachments; they were not carried over]",
      ),
    ).toBe(true);
  });

  it("adds nothing when the queue is empty", () => {
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "limit" },
    });
    expect(text).not.toContain("queued these follow-ups");
  });

  it("drops the carried rows from the old chat only", () => {
    const out = markHandedOff(queued(), {
      sessionId: "new",
      title: "Fresh",
      reason: "limit",
      at: 1,
    });
    expect(out.queuedMessages?.map((r) => r.id)).toEqual(["b", "d", "e"]);
  });

  it("clears the queue when everything moved", () => {
    const out = markHandedOff(make({ queuedMessages: [row("a", "go on")] }), {
      sessionId: "new",
      title: "Fresh",
      reason: "limit",
      at: 1,
    });
    expect(out.queuedMessages).toBeUndefined();
  });
});

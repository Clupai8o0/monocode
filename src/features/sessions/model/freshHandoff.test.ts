import { describe, expect, it } from "vitest";
import { applyHarnessEvents } from "../../../integrations/harness/core/apply";
import {
  buildFreshHandoffBrief,
  carriedFollowUps,
  dismissHandoffOffer,
  freshHandoffIntent,
  handoffOffer,
  handoffStillValid,
  markHandedOff,
  DEFAULT_CONTEXT_MARK,
  HANDOFF_OFFER_AGAIN_TOKENS,
} from "./freshHandoff";
import { canDispatchQueuedHead } from "./messageQueue";
import { newSession, titleFromPrompt, type HandedOffLink, type Session } from "./session";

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

it("cancels an explicit switch if a turn starts while policy loads", () => {
  const initial = make();
  const offer = { reason: "switch", to: "Cursor" } as const;
  expect(handoffStillValid(initial, initial, offer)).toBe(true);
  expect(handoffStillValid(initial, { ...initial, busy: true }, offer)).toBe(false);
  expect(handoffStillValid(initial, { ...initial, worktreeRemoved: true }, offer)).toBe(false);
});

describe("buildFreshHandoffBrief", () => {
  const recap = "The parser is done; the formatter still needs tests written.";

  it("keeps an orchestration proposal behind approval, including follow-ups", () => {
    const session = make({
      usageLimit: {},
      blocks: [{ ...user, intent: "orchestrate" }],
      queuedMessages: [{ id: "q", text: "add tests", attachments: [] }],
    });
    expect(freshHandoffIntent(session)).toBe("orchestrate");
    const brief = buildFreshHandoffBrief({ session, offer: { reason: "limit" } });
    expect(brief).toContain("approve the assignment");
    expect(brief).toContain("proposal:\n1. add tests");
    expect(brief).not.toContain("Do them in order");
  });

  it("keeps Plan mode through a limit until the user approves Build", () => {
    const session = make({
      usageLimit: {},
      blocks: [
        { ...user, intent: "plan", text: "migrate the database" },
        { ...user, id: "steer", sentAt: 2, text: "include a rollback plan" },
        { ...user, id: "draft", draft: true },
      ],
    });
    expect(freshHandoffIntent(session)).toBe("plan");
    const text = buildFreshHandoffBrief({ session, offer: { reason: "limit" } });
    expect(text).toContain("Build");
    session.blocks.push({ ...user, id: "build", text: "Build approved plan" });
    expect(freshHandoffIntent(session)).toBeUndefined();
  });

  it("includes sent messages only, even when a draft was saved last", () => {
    const text = buildFreshHandoffBrief({
      session: make({
        title: titleFromPrompt("unsent notes", "codex"),
        blocks: [user, { ...user, id: "draft", text: "unsent notes", draft: true }],
      }),
      offer: { reason: "switch", to: "Claude Code" },
    });
    expect(text).toContain("User: fix it");
    expect(text).not.toContain("unsent notes");
  });

  it("carries sent messages without disclosing a saved draft or its CI context", () => {
    const draft = { ...user, id: "d", draft: true, text: "unsent text", ciContext: "unsent CI" };
    const session = make({
      usageLimit: {},
      blocks: [user, draft],
      title: titleFromPrompt(draft.text, "codex"),
    });
    const brief = buildFreshHandoffBrief({ session, offer: { reason: "limit" } });
    expect(brief).toContain("fix it");
    expect(brief).not.toContain("unsent");
    expect(session.blocks).toEqual([user, draft]);
  });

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

  it("words a switch to another harness", () => {
    const text = buildFreshHandoffBrief({
      session: make({ title: "Old chat" }),
      offer: { reason: "switch", to: "Claude Code" },
      agentRecap: recap,
    });
    expect(text).toContain(
      '("Old chat"), which the user chose to continue in Claude Code. This is a fresh session',
    );
    expect(text).toContain(recap);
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

  it("keeps the earlier link when the chat continues again", () => {
    const first: HandedOffLink = { sessionId: "a", title: "A", reason: "switch", at: 1 };
    const second: HandedOffLink = { sessionId: "b", title: "B", reason: "switch", at: 2 };
    const once = markHandedOff(make(), first);
    const twice = markHandedOff(once, second);
    expect(twice.handedOffTo).toEqual(second);
    expect(twice.handedOffEarlier).toEqual([first]);
    const thrice = markHandedOff(twice, link);
    expect(thrice.handedOffEarlier).toEqual([second, first]);
    expect(once.handedOffEarlier).toBeUndefined();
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
  const queued = (): Session =>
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
        row("g", "and the changelog"),
      ],
      sendingQueuedMessageId: "e",
    });
  const link: HandedOffLink = {
    sessionId: "new",
    title: "Fresh",
    reason: "limit",
    at: 1,
  };

  it("lists the text-only rows in order at the end of the brief", () => {
    const text = buildFreshHandoffBrief({
      session: queued(),
      offer: { reason: "limit" },
    });
    expect(
      text.endsWith(
        "The user had queued these follow-ups in the old session. " +
          "Do them in order once you have picked up:\n" +
          "1. then add tests\n" +
          "2. and the changelog",
      ),
    ).toBe(true);
  });

  it("lists exactly the follow-ups the caller passes", () => {
    const session = { ...queued(), queueStatus: "paused" as const };
    const followUps = carriedFollowUps(session, false);
    const text = buildFreshHandoffBrief({
      session,
      offer: { reason: "long", contextUsed: 9000 },
      followUps,
    });
    expect(text).toContain("1. then add tests\n2. and the changelog");
    expect(
      buildFreshHandoffBrief({
        session,
        offer: { reason: "limit" },
        followUps: [],
      }),
    ).not.toContain("queued these follow-ups");
  });

  it("adds nothing when the queue is empty", () => {
    const text = buildFreshHandoffBrief({
      session: make(),
      offer: { reason: "limit" },
    });
    expect(text).not.toContain("queued these follow-ups");
  });

  it("drops only the carried rows from the old chat", () => {
    const before = queued();
    const out = markHandedOff(before, link, carriedFollowUps(before));
    expect(out.queuedMessages?.map((r) => r.id)).toEqual(["b", "c", "d", "e"]);
  });

  it("keeps a row edited or added after the brief was built", () => {
    const before = queued();
    const carried = carriedFollowUps(before);
    const later: Session = {
      ...before,
      queuedMessages: [
        row("a", "then add tests AND lint"),
        ...(before.queuedMessages ?? []).slice(1),
        row("f", "one more thing"),
      ],
    };
    const ids = markHandedOff(later, link, carried).queuedMessages?.map(
      (r) => r.id,
    );
    expect(ids).toContain("a");
    expect(ids).toContain("f");
    expect(ids).not.toContain("g");
  });

  it("carries nothing while paused, and never the row being edited", () => {
    expect(carriedFollowUps({ ...queued(), queueStatus: "paused" })).toEqual(
      [],
    );
    expect(
      carriedFollowUps({ ...queued(), editingQueuedMessageId: "a" }).map(
        (r) => r.id,
      ),
    ).toEqual(["g"]);
  });

  it("keeps restricted work out of an unrestricted handoff brief", () => {
    const session = make({
      queuedMessages: [
        row("h", "private task", { habitTurn: { runtimeMode: "supervised", clientOnly: true } }),
        row("n", "then add tests"),
      ],
    });
    expect(carriedFollowUps(session).map((r) => r.id)).toEqual(["n"]);
  });

  it("leaves plan and orchestrate requests in the old chat", () => {
    const session = make({
      queuedMessages: [
        row("p", "plan the auth fix", { intent: "plan" }),
        row("o", "split this up", { intent: "orchestrate" }),
        row("n", "then add tests"),
      ],
    });
    expect(carriedFollowUps(session).map((r) => r.id)).toEqual(["n"]);
  });

  it("leaves slash commands in the old chat", () => {
    const session = make({
      queuedMessages: [row("s", " /operator check"), row("n", "then lint")],
    });
    expect(carriedFollowUps(session).map((r) => r.id)).toEqual(["n"]);
  });

  it("carries rows the limit held, but not a pause the user chose", () => {
    const held = { ...queued(), queueStatus: "paused" as const };
    expect(carriedFollowUps(held, false).map((r) => r.id)).toEqual([
      "a",
      "g",
    ]);
    expect(carriedFollowUps(held, true)).toEqual([]);
    const limited = { ...held, usageLimit: { at: 1 } as never };
    expect(carriedFollowUps(limited).map((r) => r.id)).toEqual(["a", "g"]);
  });

  it("leaves restored rows behind even when a new limit holds the whole queue", () => {
    const session = make({
      usageLimit: {},
      queueStatus: "paused",
      queuedMessages: [row("old", "release"), row("new", "add tests")],
    });
    const holds = [
      { owner: "quit", key: "quit", ids: ["old"], seq: 1 },
      { owner: "failure", key: "failure", ids: ["old", "new"], seq: 2 },
    ] as const;
    const followUps = carriedFollowUps(session, false, holds);
    const text = buildFreshHandoffBrief({ session, offer: { reason: "limit" }, followUps });
    expect(text).not.toContain("release");
    expect(text).toContain("add tests");
    expect(markHandedOff(session, link, followUps).queuedMessages).toEqual([
      session.queuedMessages![0],
    ]);
    expect(carriedFollowUps({ ...session, queueHolds: holds })).toEqual(followUps);
  });

  it("preserves a pre-existing pause on an app-drained queue at a limit", () => {
    const before = make({
      harness: "cursor",
      queueStatus: "paused",
      queuedMessages: [row("old", "release")],
    });
    const limit = [
      { type: "session.error", message: "Quota exceeded" },
      { type: "usage.limited", resetsAt: 1000 },
    ] as const;
    expect(carriedFollowUps(applyHarnessEvents(before, limit))).toEqual([]);
    const active = applyHarnessEvents({ ...before, queueStatus: "active" }, limit);
    expect(carriedFollowUps(active)).toEqual(before.queuedMessages);
  });

  it("clears the queue when everything moved, and keeps it without a snapshot", () => {
    const before = make({ queuedMessages: [row("a", "go on")] });
    expect(
      markHandedOff(before, link, carriedFollowUps(before)).queuedMessages,
    ).toBeUndefined();
    expect(markHandedOff(before, link).queuedMessages).toHaveLength(1);
  });
});

describe("handoff queue hold", () => {
  const row = (id: string) => ({ id, text: id, attachments: [] });
  it("an app hold stops the app-drained queue until its owner releases it", () => {
    const s = make({ queuedMessages: [row("a")] });
    expect(canDispatchQueuedHead(s)).toBe(true);
    const held = {
      ...s,
      queueHolds: [{ owner: "handoff" as const, key: "n", ids: ["a"], seq: 1 }],
    };
    expect(canDispatchQueuedHead(held)).toBe(false);
  });
});

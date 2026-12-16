import { describe, expect, it } from "vitest";
import {
  NeedsLedger,
  bannersDue,
  dueAgain,
  failureKey,
  needsBySession,
  needsCount,
  needsCountByProject,
  needsItems,
  titleWithNeeds,
  type NeedsInput,
  type NeedsItem,
  type NeedsKind,
  type NeedsSession,
  type RuntimeView,
} from "./needsYou";

function sess(over: Record<string, unknown> = {}): NeedsSession {
  return { id: "s1", cwd: "/p", blocks: [], ...over } as NeedsSession;
}
function approval(requestId: number, decided?: string) {
  return {
    id: `b${requestId}`,
    role: "assistant",
    text: "",
    approval: decided ? { requestId, decided } : { requestId },
  };
}
function rt(over: Partial<RuntimeView> = {}): RuntimeView {
  return { phase: "idle", queuePaused: false, heldCount: 0, ...over };
}
function run(
  sessions: NeedsSession[],
  runtimes: Record<string, RuntimeView> = {},
  extra: Partial<NeedsInput> = {},
) {
  return needsItems({
    sessions,
    runtimes: new Map(Object.entries(runtimes)),
    seenFailures: new Set(),
    now: 1000,
    ...extra,
  });
}
function item(key: string, kind: NeedsItem["kind"], sessionId = "s1") {
  return { key, kind, sessionId, projectPath: "/p" } as NeedsItem;
}

describe("needsItems", () => {
  it("lights approval per undecided block", () => {
    const s = sess({
      blocks: [approval(7), approval(8), approval(9, "allow")],
    });
    const items = run([s]);
    expect(items.map((i) => i.key)).toEqual(["s1|approval|7", "s1|approval|8"]);
    expect(items[0].requestId).toBe(7);
    expect(needsCount(items)).toBe(1);
  });

  it("lights question from pendingQuestion", () => {
    const items = run([
      sess({ pendingQuestion: { requestId: 3, questions: [] } }),
    ]);
    expect(items).toEqual([
      {
        key: "s1|question|3",
        sessionId: "s1",
        projectPath: "/p",
        kind: "question",
        requestId: 3,
      },
    ]);
  });

  it("skips inboxAsk, ephemeral and worktreeRemoved sessions", () => {
    const blocks = [approval(1)];
    expect(run([sess({ blocks, inboxAsk: {} })])).toEqual([]);
    expect(run([sess({ blocks, ephemeral: true })])).toEqual([]);
    expect(run([sess({ blocks, worktreeRemoved: true })])).toEqual([]);
  });

  it("orders by kind, then session order", () => {
    const a = sess({ id: "a", queueStatus: "paused", queuedMessages: [{}] });
    const b = sess({ id: "b", blocks: [approval(1)] });
    const c = sess({
      id: "c",
      pendingQuestion: { requestId: 2, questions: [] },
    });
    const d = sess({ id: "d", blocks: [approval(5)] });
    expect(run([a, b, c, d]).map((i) => i.key)).toEqual([
      "b|approval|1",
      "d|approval|5",
      "c|question|2",
      "a|held|paused",
    ]);
  });

  describe("limit", () => {
    it("lights from usageLimit", () => {
      const items = run([sess({ usageLimit: { resetsAt: 5000 } })]);
      expect(items.map((i) => i.key)).toEqual(["s1|limit"]);
      expect(run([sess({ usageLimit: {} })])[0].key).toBe("s1|limit");
    });
    it("keeps its key as usageLimit, the ending and the reset time arrive", () => {
      const r = rt({
        phase: "failed",
        failure: { kind: "limit" },
        lastEnding: { status: "failed", at: 42, kind: "limit" },
      });
      const first = run([sess({ usageLimit: {} })], {}, { now: 1 })[0].key;
      const before = run([sess({ usageLimit: {} })], { s1: r }, { now: 1 })[0]
        .key;
      const after = run(
        [sess({ usageLimit: { resetsAt: 9000 } })],
        { s1: { ...r, failure: { kind: "limit", resetsAt: 9000 } } },
        { now: 1 },
      )[0].key;
      expect(first).toBe("s1|limit");
      expect(before).toBe(first);
      expect(after).toBe(first);
    });
    it("clears once the work was handed off, even with the failed ending", () => {
      const r = rt({ phase: "failed", failure: { kind: "limit" } });
      const handedOffTo = {
        sessionId: "s2",
        title: "t",
        reason: "limit" as const,
        at: 1,
      };
      expect(run([sess({ handedOffTo })], { s1: r })).toEqual([]);
    });
    it("is suppressed by resumeAtReset", () => {
      expect(run([sess({ usageLimit: { resumeAtReset: true } })])).toEqual([]);
    });
    it("clears once now >= usageLimit.resetsAt", () => {
      const s = sess({ usageLimit: { resetsAt: 1000 } });
      expect(run([s], {}, { now: 999 })).toHaveLength(1);
      expect(run([s], {}, { now: 1000 })).toEqual([]);
    });
    it("clears once now >= failure.resetsAt", () => {
      const r = rt({
        phase: "failed",
        failure: { kind: "limit", resetsAt: 2000 },
      });
      expect(run([sess()], { s1: r }, { now: 1999 })[0].key).toBe("s1|limit");
      expect(run([sess()], { s1: r }, { now: 2000 })).toEqual([]);
    });
    it("runtime failure kind limit is limit, not failed", () => {
      const r = rt({ phase: "failed", failure: { kind: "limit" } });
      const items = run([sess()], { s1: r });
      expect(items.map((i) => i.kind)).toEqual(["limit"]);
    });
    it("ignores only the expired runtime ending when the session notice is gone", () => {
      const r = rt({
        phase: "failed", failure: { kind: "limit" },
        lastEnding: { status: "failed", at: 42, kind: "limit" },
      });
      const seenFailures = new Set([failureKey("s1", r)]);
      expect(run([sess()], { s1: r }, { seenFailures })).toEqual([]);
      expect(run([sess({ usageLimit: {} })], { s1: r }, { seenFailures })[0].kind).toBe("limit");
    });
  });

  describe("failed", () => {
    const ending = { status: "failed", at: 42, kind: "crash" } as const;
    it("lights for start and crash", () => {
      for (const kind of ["start", "crash"] as const) {
        const r = rt({
          phase: "failed",
          failure: { kind },
          lastEnding: ending,
        });
        const items = run([sess()], { s1: r });
        expect(items.map((i) => [i.kind, i.key])).toEqual([
          ["failed", "s1|failed|42"],
        ]);
      }
    });
    it("hides once seen", () => {
      const r = rt({
        phase: "failed",
        failure: { kind: "crash" },
        lastEnding: ending,
      });
      const seen = new Set(["s1|failed|42"]);
      expect(run([sess()], { s1: r }, { seenFailures: seen })).toEqual([]);
    });
    it("does not light when phase is not failed", () => {
      const r = rt({ failure: { kind: "crash" } });
      expect(run([sess()], { s1: r })).toEqual([]);
    });
    it("failureKey uses lastEnding.at only for failures", () => {
      expect(failureKey("x", { lastEnding: ending })).toBe("x|failed|42");
      expect(
        failureKey("x", { lastEnding: { status: "completed", at: 9 } }),
      ).toBe("x|failed|0");
      expect(failureKey("x", {})).toBe("x|failed|0");
    });
  });

  describe("held", () => {
    it("lights from runtime", () => {
      const r = rt({
        queuePaused: true,
        heldCount: 1,
        holdReason: "turn-failed" as never,
      });
      expect(run([sess()], { s1: r })[0].key).toBe("s1|held|turn-failed");
      expect(
        run([sess()], { s1: rt({ queuePaused: true, heldCount: 0 }) }),
      ).toEqual([]);
      expect(
        run([sess()], { s1: rt({ queuePaused: false, heldCount: 2 }) }),
      ).toEqual([]);
    });
    it("falls back to Session fields without a runtime", () => {
      const s = sess({ queueStatus: "paused", queuedMessages: [{}] });
      expect(run([s]).map((i) => i.kind)).toEqual(["held"]);
      expect(
        run([sess({ queueStatus: "paused", queuedMessages: [] })]),
      ).toEqual([]);
      expect(
        run([sess({ queueStatus: "active", queuedMessages: [{}] })]),
      ).toEqual([]);
    });
    it("runtime wins over Session fields", () => {
      const s = sess({ queueStatus: "paused", queuedMessages: [{}] });
      expect(run([s], { s1: rt() })).toEqual([]);
    });
  });

  describe("keys", () => {
    it("are stable for equal input and change with the case", () => {
      const keys = (n: number) => run([sess({ blocks: [approval(n)] })])[0].key;
      expect(keys(7)).toBe(keys(7));
      expect(keys(7)).not.toBe(keys(8));
      const f = (at: number) =>
        run([sess()], {
          s1: rt({
            phase: "failed",
            failure: { kind: "crash" },
            lastEnding: { status: "failed", at, kind: "crash" },
          }),
        })[0].key;
      expect(f(1)).not.toBe(f(2));
      const l = (at: number) =>
        run([sess({ usageLimit: {} })], {
          s1: rt({
            phase: "failed",
            failure: { kind: "limit" },
            lastEnding: { status: "failed", at, kind: "limit" },
          }),
        })[0].key;
      // A limit stays one case until it clears, even if a retry hits it again.
      expect(l(5000)).toBe(l(5000));
      expect(l(5000)).toBe(l(6000));
    });
  });
});

describe("needsBySession and counts", () => {
  it("approval beats failed", () => {
    const m = needsBySession([
      item("a", "failed"),
      item("b", "approval"),
      item("c", "held", "s2"),
    ]);
    expect(m.get("s1")).toBe("approval");
    expect(m.get("s2")).toBe("held");
  });
  it("needsCount counts sessions once", () => {
    expect(
      needsCount([
        item("a", "approval"),
        item("b", "approval"),
        item("c", "held", "s2"),
      ]),
    ).toBe(2);
    expect(needsCount([])).toBe(0);
  });
  it("needsCountByProject groups with samePath", () => {
    const at = (key: string, sessionId: string, projectPath: string) =>
      ({ key, kind: "approval", sessionId, projectPath }) as NeedsItem;
    const items = [
      at("1", "a", "/Proj"),
      at("2", "a", "/Proj"),
      at("3", "b", "/proj/"),
      at("4", "c", "/other"),
    ];
    const same = (x: string, y: string) =>
      x.toLowerCase().replace(/\/$/, "") === y.toLowerCase().replace(/\/$/, "");
    const m = needsCountByProject(items, same);
    expect([...m]).toEqual([
      ["/Proj", 2],
      ["/other", 1],
    ]);
  });
});

describe("titleWithNeeds", () => {
  it("formats 0, 1 and many", () => {
    expect(titleWithNeeds("T", 0)).toBe("T");
    expect(titleWithNeeds("T", 1)).toBe("1 needs you · T");
    expect(titleWithNeeds("T", 2)).toBe("2 need you · T");
  });
});

describe("NeedsLedger", () => {
  it("lights, holds and clears", () => {
    const l = new NeedsLedger();
    const a = item("a", "approval");
    const b = item("b", "question");
    expect(l.update([a, b]).lit.map((i) => i.key)).toEqual(["a", "b"]);
    expect(l.update([a, b])).toEqual({ lit: [], cleared: [] });
    const r = l.update([a]);
    expect(r.lit).toEqual([]);
    expect(r.cleared.map((i) => i.key)).toEqual(["b"]);
    expect([...l.current().keys()]).toEqual(["a"]);
  });
  it("counts a re-added key as lit twice", () => {
    const l = new NeedsLedger();
    const a = item("a", "approval");
    l.update([a]);
    l.update([]);
    l.update([a]);
    expect(l.stats().get("a")).toEqual({
      kind: "approval",
      lit: 2,
      cleared: 1,
    });
  });
});

describe("dueAgain", () => {
  const delay = 100;
  const a = item("a", "approval");
  const q = item("q", "question");
  const state = () => ({
    seen: new Map<string, number>(),
    alerted: new Set<string>(),
  });

  it("is not due before the delay, due once after, never again", () => {
    const { seen, alerted } = state();
    expect(dueAgain([a], seen, alerted, 0, delay)).toEqual([]);
    expect(dueAgain([a], seen, alerted, 99, delay)).toEqual([]);
    expect(dueAgain([a], seen, alerted, 100, delay)).toEqual([a]);
    expect(dueAgain([a], seen, alerted, 500, delay)).toEqual([]);
  });
  it("forgets keys that leave and starts fresh on return", () => {
    const { seen, alerted } = state();
    dueAgain([a], seen, alerted, 0, delay);
    expect(dueAgain([a], seen, alerted, 100, delay)).toEqual([a]);
    dueAgain([], seen, alerted, 150, delay);
    expect(seen.size).toBe(0);
    expect(dueAgain([a], seen, alerted, 200, delay)).toEqual([]);
    expect(dueAgain([a], seen, alerted, 300, delay)).toEqual([a]);
  });
  it("ignores failed, limit and held", () => {
    const { seen, alerted } = state();
    const others = [item("f", "failed"), item("l", "limit"), item("h", "held")];
    dueAgain(others, seen, alerted, 0, delay);
    expect(dueAgain(others, seen, alerted, 1000, delay)).toEqual([]);
  });
  it("skip holds a key back without marking it", () => {
    const { seen, alerted } = state();
    dueAgain([a, q], seen, alerted, 0, delay);
    expect(dueAgain([a, q], seen, alerted, 100, delay, new Set(["a"]))).toEqual(
      [q],
    );
    expect(alerted.has("a")).toBe(false);
    expect(dueAgain([a, q], seen, alerted, 101, delay)).toEqual([a]);
  });
});

describe("bannersDue", () => {
  const item = (
    sessionId: string,
    kind: NeedsKind,
    n: number,
  ): NeedsItem => ({
    key: `${sessionId}|${kind}|${n}`,
    sessionId,
    projectPath: "/p",
    kind,
    requestId: n,
  });
  const yes = () => true;

  it("banners each case once", () => {
    const decided = new Map<string, boolean>();
    const a = item("s1", "approval", 1);
    expect(bannersDue([a], [], decided, yes)).toEqual([a]);
    expect(bannersDue([a], [], decided, yes)).toEqual([]);
  });

  it("holds a session's second case until the first clears", () => {
    const decided = new Map<string, boolean>();
    const a = item("s1", "approval", 1);
    const b = item("s1", "approval", 2);
    const other = item("s2", "question", 3);
    expect(bannersDue([a, b, other], [], decided, yes)).toEqual([a, other]);
    // An unrelated update while the first still stands: still held.
    expect(bannersDue([a, b, other], [], decided, yes)).toEqual([]);
    expect(bannersDue([b, other], [a], decided, yes)).toEqual([b]);
  });

  it("a skipped case does not hold the session's others", () => {
    const decided = new Map<string, boolean>();
    const stale = item("s1", "failed", 1);
    const ask = item("s1", "approval", 2);
    expect(
      bannersDue([stale, ask], [], decided, (i) => i.kind !== "failed"),
    ).toEqual([ask]);
    expect(decided.get(stale.key)).toBe(false);
  });

  it("asks again while the answer is not known yet", () => {
    const decided = new Map<string, boolean>();
    const l = item("s1", "limit", 0);
    expect(bannersDue([l], [], decided, () => undefined)).toEqual([]);
    expect(decided.has(l.key)).toBe(false);
    expect(bannersDue([l], [], decided, yes)).toEqual([l]);
  });

  it("never banners held", () => {
    expect(bannersDue([item("s1", "held", 1)], [], new Map(), yes)).toEqual(
      [],
    );
  });

  it("a case that clears and comes back is bannered again", () => {
    const decided = new Map<string, boolean>();
    const l = item("s1", "limit", 0);
    expect(bannersDue([l], [], decided, yes)).toEqual([l]);
    expect(bannersDue([], [l], decided, yes)).toEqual([]);
    expect(bannersDue([l], [], decided, yes)).toEqual([l]);
  });
});


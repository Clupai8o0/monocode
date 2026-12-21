import { describe, expect, it } from "vitest";
import { newSession } from "../model/session";
import {
  WindowModelRuns,
  estimateSessionCacheBytes,
  rememberLoadedSession,
} from "./sessionCache";

function chat(id: string): ReturnType<typeof newSession> {
  const session = newSession("cursor", "/tmp/project");
  session.id = id;
  return session;
}

describe("WindowModelRuns", () => {
  const run = {
    id: "r1",
    route: "codex",
    task: "ask",
    startedAt: 1,
    expiresAt: 30_001,
  } as const;

  it("publishes the identities of chats with runs even when detached", () => {
    let reported: ReturnType<typeof chat>[] = [];
    const runs = new WindowModelRuns((sessions) => { reported = sessions; });
    const session = { ...chat("a"), orchestrationLeadId: "lead", modelRuns: [run] };
    runs.remember(session, 1);
    expect(reported).toMatchObject([{ id: "a", orchestrationLeadId: "lead", modelRuns: [run] }]);
    runs.forget(session.id);
    expect(reported).toEqual([]);
  });

  it("keeps only the run and caller identity when the transcript is evicted", () => {
    const runs = new WindowModelRuns();
    const session = chat("detached");
    session.blocks = [{ id: "b", role: "user", text: "Review" }];
    session.modelRuns = [run];
    const cache = new Map();
    runs.remember(session, 1);
    rememberLoadedSession(cache, session, 1);
    expect(cache.get(session.id).modelRuns).toBeUndefined();
    rememberLoadedSession(cache, chat("other"), 1);
    expect(cache.has(session.id)).toBe(false);
    expect(runs.get(session.id)?.blocks).toEqual([]);
    expect(runs.restore(chat(session.id), 2).modelRuns).toEqual([run]);
    runs.remember({ ...runs.get(session.id)!, modelRuns: undefined }, 3);
    expect(runs.restore(session, 4).modelRuns).toBeUndefined();
  });

  it("drops runs on expiry, archive, deletion or restart", () => {
    const runs = new WindowModelRuns();
    const session = { ...chat("a"), modelRuns: [run] };
    runs.remember(session, 1);
    expect(new WindowModelRuns().restore(session, 2).modelRuns).toBeUndefined();
    expect(runs.restore(session, run.expiresAt).modelRuns).toBeUndefined();
    expect(runs.get(session.id)).toBeUndefined();
    runs.remember(session, 1);
    runs.forget(session.id);
    expect(runs.restore(session, 2).modelRuns).toBeUndefined();
    runs.remember(session, 1);
    runs.forgetProject((cwd) => cwd === session.cwd);
    expect(runs.get(session.id)).toBeUndefined();
  });

  it("prunes detached runs without a report source and publishes the next deadline", () => {
    let reported: ReturnType<typeof chat>[] = [];
    const runs = new WindowModelRuns((sessions) => { reported = sessions; });
    const later = { ...run, id: "r2", expiresAt: 60_001 };
    runs.remember({ ...chat("a"), modelRuns: [run, later] }, 1);
    runs.remember({ ...chat("b"), modelRuns: [run] }, 1);
    runs.prune("a", run.expiresAt);
    runs.prune("b", run.expiresAt);
    expect(reported).toMatchObject([{ id: "a", modelRuns: [later] }]);
    runs.prune("a", later.expiresAt);
    expect(reported).toEqual([]);
  });
});

describe("rememberLoadedSession", () => {
  it("leaves live jobs alone but never caches them with a released transcript", () => {
    const cache = new Map();
    const job = { id: "j", kind: "shell", description: "Build", startedAt: 1 } as const;
    const session = { ...chat("a"), jobs: [job] };
    rememberLoadedSession(cache, session);
    expect(session.jobs).toEqual([job]);
    expect(cache.get(session.id).jobs).toBeUndefined();
  });

  it("keeps the newest session and drops the oldest past the limit", () => {
    const cache = new Map();
    rememberLoadedSession(cache, chat("a"), 2);
    rememberLoadedSession(cache, chat("b"), 2);
    rememberLoadedSession(cache, chat("c"), 2);
    expect([...cache.keys()]).toEqual(["b", "c"]);
  });

  it("treats a repeat as newest so it is not evicted", () => {
    const cache = new Map();
    rememberLoadedSession(cache, chat("a"), 2);
    rememberLoadedSession(cache, chat("b"), 2);
    rememberLoadedSession(cache, chat("a"), 2);
    rememberLoadedSession(cache, chat("c"), 2);
    expect([...cache.keys()]).toEqual(["a", "c"]);
  });

  it("evicts by estimated memory as well as entry count", () => {
    const cache = new Map();
    const a = chat("a");
    const b = chat("b");
    a.blocks = [{ id: "a1", role: "assistant", text: "a".repeat(200) }];
    b.blocks = [{ id: "b1", role: "assistant", text: "b".repeat(200) }];
    const budget = Math.max(
      estimateSessionCacheBytes(a),
      estimateSessionCacheBytes(b),
    );

    rememberLoadedSession(cache, a, 12, budget);
    rememberLoadedSession(cache, b, 12, budget);
    expect([...cache.keys()]).toEqual(["b"]);
  });

  it("does not retain one session larger than the whole budget", () => {
    const cache = new Map();
    const oversized = chat("large");
    oversized.blocks = [
      { id: "large-1", role: "assistant", text: "x".repeat(1_000) },
    ];

    rememberLoadedSession(cache, oversized, 12, 100);
    expect(cache.size).toBe(0);
  });
});

import { beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import type { PrEvent } from "../data/prWatchApi";
import {
  clearPrCardNotes,
  prCardOf,
  publishPrCards,
  setPrCardNote,
  type PrNoteUntil,
} from "./prCards";
import {
  deliverPrEvents,
  resetRefusedWakes,
  shouldWake,
  wakeNote,
  type ChatPlace,
} from "./prWake";

beforeEach(() => {
  resetRefusedWakes();
});

function chat(patch: Partial<Session> = {}): Session {
  return { ...newSession("codex", "/tmp/project", "codex:test"), id: "s1", ...patch };
}

function wake(patch: Partial<PrEvent> = {}): PrEvent {
  return {
    sessionId: "s1",
    kind: "wake",
    repo: "acme/widgets",
    number: 7,
    title: "Add the widget",
    url: "https://github.com/acme/widgets/pull/7",
    head: "abc",
    text: "PR #7 changed while you were waiting.",
    ...patch,
  };
}

function card() {
  return {
    sessionId: "s1",
    repo: "acme/widgets",
    number: 7,
    title: "Add the widget",
    url: "https://github.com/acme/widgets/pull/7",
    state: "open" as const,
    passed: 0,
    failed: 1,
    pending: 0,
    watching: true,
    wakes: 1,
    polledAt: 1,
  };
}

function harness(sessions: Session[] = [chat()]) {
  publishPrCards([card()]);
  const rows = [...sessions];
  const take = vi.fn(async (): Promise<PrEvent | null> => wake());
  const putBack = vi.fn(async () => true);
  const ensureOpenSession = vi.fn(async (id: string): Promise<Session | null> => {
    const found = rows.find((row) => row.id === id);
    if (found) {
      return found;
    }
    const made = chat({ id });
    rows.push(made);
    return made;
  });
  const release = vi.fn();
  const submitSession = vi.fn(async () => true);
  const place = vi.fn(async (): Promise<ChatPlace> => "closed");
  const viewed = vi.fn(() => false);
  const elsewhere = vi.fn(async () => false);
  const closing = vi.fn(() => false);
  const onSettled = vi.fn();
  const clock = { at: 1_000_000 };
  const note = vi.fn((sessionId: string, text: string, until: PrNoteUntil) =>
    setPrCardNote(sessionId, text, until),
  );
  const run = (events: PrEvent[]) =>
    deliverPrEvents(events, {
      sessions: () => rows,
      place,
      viewed,
      elsewhere,
      closing,
      take,
      putBack,
      ensureOpenSession,
      release,
      submitSession,
      note,
      onSettled,
      now: () => clock.at,
    });
  return {
    clock,
    rows, take, putBack, ensureOpenSession, release, submitSession,
    place, viewed, elsewhere, closing, onSettled, note, run,
  };
}

it("leaves a busy chat's wake pending", async () => {
  const running = harness([chat({ busy: true })]);
  await running.run([wake()]);
  expect(running.take).not.toHaveBeenCalled();
  expect(running.submitSession).not.toHaveBeenCalled();

  const queued = harness([chat({ queuedMessages: [{ id: "q", text: "later", attachments: [] }] })]);
  await queued.run([wake()]);
  expect(queued.take).not.toHaveBeenCalled();

  const approval = harness([
    chat({
      blocks: [{ id: "b", role: "assistant", text: "", approval: { requestId: 4 } }],
    }),
  ]);
  await approval.run([wake()]);
  expect(approval.take).not.toHaveBeenCalled();

  const question = harness([
    chat({
      pendingQuestion: {
        requestId: 3,
        questions: [],
      },
    }),
  ]);
  await question.run([wake()]);
  expect(question.take).not.toHaveBeenCalled();
  expect(question.submitSession).not.toHaveBeenCalled();
});

it("does not send when another window already took the wake", async () => {
  const wakeRun = harness();
  wakeRun.take.mockResolvedValue(null);
  await wakeRun.run([wake()]);
  expect(wakeRun.take).toHaveBeenCalledExactlyOnceWith("s1", "wake");
  expect(wakeRun.ensureOpenSession).not.toHaveBeenCalled();
  expect(wakeRun.submitSession).not.toHaveBeenCalled();
});

it("opens a closed chat in the background and submits the wake text once", async () => {
  const wakeRun = harness([]);
  await wakeRun.run([wake()]);
  expect(wakeRun.place).toHaveBeenCalledExactlyOnceWith("s1");
  expect(wakeRun.take).toHaveBeenCalledExactlyOnceWith("s1", "wake");
  expect(wakeRun.ensureOpenSession).toHaveBeenCalledExactlyOnceWith("s1");
  expect(wakeRun.submitSession).toHaveBeenCalledExactlyOnceWith(
    "s1",
    "PR #7 changed while you were waiting.",
    [],
  );
  expect(wakeRun.ensureOpenSession.mock.invocationCallOrder[0]).toBeLessThan(
    wakeRun.take.mock.invocationCallOrder[0]!,
  );
  expect(wakeRun.release).toHaveBeenCalledExactlyOnceWith("s1");
});

it("puts a refused or thrown send back and notes why", async () => {
  const thrown = harness();
  thrown.submitSession.mockRejectedValueOnce(new Error("the turn was refused"));
  await thrown.run([wake()]);
  expect(thrown.putBack).toHaveBeenCalledExactlyOnceWith(wake());
  expect(prCardOf("s1")?.note).toBe(wakeNote("the turn was refused"));

  resetRefusedWakes();
  const refused = harness([]);
  refused.submitSession.mockResolvedValueOnce(false);
  await refused.run([wake()]);
  expect(refused.putBack).toHaveBeenCalledExactlyOnceWith(wake());
  expect(prCardOf("s1")?.note).toBe(wakeNote("the message was not sent"));
  expect(refused.release).toHaveBeenCalledExactlyOnceWith("s1");
});

it("waits half an hour before a refused send is tried again", async () => {
  for (const open of [true, false]) {
    resetRefusedWakes();
    const run = harness(open ? [chat()] : []);
    run.submitSession.mockResolvedValueOnce(false);
    await run.run([wake()]);
    run.clock.at += 30 * 60_000 - 1;
    await run.run([wake()]);
    expect(run.take).toHaveBeenCalledOnce();
    expect(run.submitSession).toHaveBeenCalledOnce();
    expect(run.ensureOpenSession).toHaveBeenCalledTimes(open ? 0 : 1);
    run.clock.at += 1;
    run.take.mockResolvedValue(wake());
    await run.run([wake()]);
    expect(run.submitSession).toHaveBeenCalledTimes(2);
  }
});

it("holds only the refused chat and text, and forgets it after a send", async () => {
  const run = harness([chat(), chat({ id: "s2" })]);
  run.submitSession.mockRejectedValueOnce("no");
  await run.run([wake()]);
  await run.run([wake({ sessionId: "s2" })]);
  expect(run.submitSession).toHaveBeenCalledTimes(2);
  const next = wake({ text: "PR #7 changed again." });
  run.take.mockResolvedValue(next);
  await run.run([next]);
  expect(run.submitSession).toHaveBeenCalledTimes(3);
  run.clock.at += 30 * 60_000;
  run.take.mockResolvedValue(wake());
  await run.run([wake()]);
  await run.run([wake()]);
  expect(run.submitSession).toHaveBeenCalledTimes(5);
});

it("tries again at once when the chat was only not ready", async () => {
  const run = harness();
  run.take.mockImplementationOnce(async () => {
    run.rows[0] = chat({ busy: true });
    return wake();
  });
  await run.run([wake()]);
  run.rows[0] = chat();
  await run.run([wake()]);
  expect(run.submitSession).toHaveBeenCalledOnce();
});

it("wakes a chat whose usage limit has already reset", async () => {
  const waiting = harness([chat({ usageLimit: { resetsAt: 1_000_001 } })]);
  await waiting.run([wake()]);
  expect(waiting.take).not.toHaveBeenCalled();

  const over = harness([chat({ usageLimit: { resetsAt: 1_000_000 } })]);
  await over.run([wake()]);
  expect(over.submitSession).toHaveBeenCalledOnce();
});

it("notes on the card that a removed folder's chat was not woken", async () => {
  const text = "Not woken: this chat's folder was removed.";
  for (const run of [harness([chat({ worktreeRemoved: true })]), harness([])]) {
    run.place.mockResolvedValue("removed");
    await run.run([wake()]);
    expect(prCardOf("s1")?.note).toBe(text);
  }
  clearPrCardNotes();
  const taken = harness([chat({ worktreeRemoved: true })]);
  taken.take.mockResolvedValue(null);
  await taken.run([wake()]);
  expect(prCardOf("s1")?.note).toBeUndefined();

  const archived = harness([]);
  archived.place.mockResolvedValue("archived");
  await archived.run([wake()]);
  expect(prCardOf("s1")?.note).toBeUndefined();
});

it("leaves the event when the chat is only shown here or runs in another window", async () => {
  const shown = harness();
  shown.viewed.mockReturnValue(true);
  await shown.run([wake()]);
  expect(shown.take).not.toHaveBeenCalled();

  const away = harness([]);
  away.elsewhere.mockResolvedValue(true);
  await away.run([wake()]);
  expect(away.ensureOpenSession).not.toHaveBeenCalled();
  expect(away.take).not.toHaveBeenCalled();

  const claimed = harness([]);
  claimed.viewed.mockReturnValue(true);
  await claimed.run([wake()]);
  expect(claimed.take).not.toHaveBeenCalled();
  expect(claimed.release).toHaveBeenCalledExactlyOnceWith("s1");
});

it("takes and drops the wake of a chat whose worktree was removed", async () => {
  for (const run of [harness([chat({ worktreeRemoved: true })]), harness([])]) {
    run.place.mockResolvedValue("removed");
    await run.run([wake()]);
    expect(run.take).toHaveBeenCalledOnce();
    expect(run.ensureOpenSession).not.toHaveBeenCalled();
    expect(run.submitSession).not.toHaveBeenCalled();
  }
});

it("takes nothing when the background open is refused or throws", async () => {
  const refused = harness([]);
  refused.ensureOpenSession.mockResolvedValue(null);
  await refused.run([wake()]);
  const thrown = harness([]);
  thrown.ensureOpenSession.mockRejectedValue(new Error("no"));
  await thrown.run([wake()]);
  for (const run of [refused, thrown]) {
    expect(run.take).not.toHaveBeenCalled();
    expect(run.putBack).not.toHaveBeenCalled();
    expect(run.release).toHaveBeenCalledExactlyOnceWith("s1");
  }
});

it("asks the opened chat before taking: a saved paused queue or question waits", async () => {
  for (const patch of [
    { queuedMessages: [{ id: "q", text: "later", attachments: [] }], queueStatus: "paused" as const },
    { pendingQuestion: { requestId: 3, questions: [] } },
  ]) {
    const run = harness([]);
    run.ensureOpenSession.mockResolvedValue(chat(patch));
    await run.run([wake()]);
    expect(run.take).not.toHaveBeenCalled();
    expect(run.release).toHaveBeenCalledExactlyOnceWith("s1");
  }
});

it("reads the chat again before the send and puts the wake back if it got busy", async () => {
  const run = harness();
  run.take.mockImplementation(async () => {
    run.rows[0] = chat({ busy: true });
    return wake();
  });
  await run.run([wake()]);
  expect(run.submitSession).not.toHaveBeenCalled();
  expect(run.putBack).toHaveBeenCalledExactlyOnceWith(wake());
});

it("does not wake a chat at its usage limit", async () => {
  const run = harness([chat({ usageLimit: { resetsAt: null } as unknown as Session["usageLimit"] })]);
  await run.run([wake()]);
  expect(run.take).not.toHaveBeenCalled();
});

it("takes nothing while closing", async () => {
  const live = harness();
  live.closing.mockReturnValue(true);
  await live.run([wake()]);
  const gone = harness([]);
  gone.place.mockResolvedValue("deleted");
  gone.closing.mockReturnValue(true);
  await gone.run([wake()]);
  expect(live.take).not.toHaveBeenCalled();
  expect(gone.take).not.toHaveBeenCalled();
});

it("goes on with the batch when one event fails", async () => {
  const run = harness([chat(), chat({ id: "s2" })]);
  run.take.mockRejectedValueOnce("offline");
  await expect(run.run([wake(), wake({ sessionId: "s2" })])).resolves.toBeUndefined();
  expect(run.submitSession).toHaveBeenCalledExactlyOnceWith("s2", wake().text, []);
});

it("takes an archived or deleted chat's wake and does not send it", async () => {
  for (const place of ["archived", "deleted"] as const) {
    const wakeRun = harness([]);
    wakeRun.place.mockResolvedValue(place);
    await wakeRun.run([wake()]);
    expect(wakeRun.take).toHaveBeenCalledExactlyOnceWith("s1", "wake");
    expect(wakeRun.ensureOpenSession).not.toHaveBeenCalled();
    expect(wakeRun.submitSession).not.toHaveBeenCalled();
  }
});

it("passes a merged or closed pull request on without taking it", async () => {
  const wakeRun = harness();
  const merged = wake({ kind: "merged" });
  const closed = wake({ kind: "closed", sessionId: "s2" });
  await wakeRun.run([merged, closed]);
  expect(wakeRun.onSettled).toHaveBeenCalledTimes(2);
  expect(wakeRun.onSettled).toHaveBeenNthCalledWith(1, merged);
  expect(wakeRun.onSettled).toHaveBeenNthCalledWith(2, closed);
  expect(wakeRun.take).not.toHaveBeenCalled();
  expect(wakeRun.submitSession).not.toHaveBeenCalled();
});

it("wakes an idle chat and holds one that still needs the user", () => {
  expect(shouldWake(chat())).toBe(true);
  expect(shouldWake(chat({ busy: true }))).toBe(false);
  expect(shouldWake(chat({ runtimeBusy: true }))).toBe(false);
});

it("leaves the wake to the automatic resume while one is set for the limit", async () => {
  const armed = harness([chat({ usageLimit: { resetsAt: 1, resumeAtReset: true } })]);
  await armed.run([wake()]);
  expect(armed.take).not.toHaveBeenCalled();
  expect(armed.submitSession).not.toHaveBeenCalled();

  const manual = harness([chat({ usageLimit: { resetsAt: 1, resumeAtReset: false } })]);
  await manual.run([wake()]);
  expect(manual.submitSession).toHaveBeenCalledOnce();
});

it("says how long each note stays on the card", async () => {
  const refused = harness();
  refused.submitSession.mockResolvedValueOnce(false);
  await refused.run([wake()]);
  expect(refused.note).toHaveBeenCalledExactlyOnceWith(
    "s1",
    wakeNote("the message was not sent"),
    "wake",
  );

  const removed = harness([chat({ worktreeRemoved: true })]);
  await removed.run([wake()]);
  expect(removed.note).toHaveBeenCalledExactlyOnceWith(
    "s1",
    "Not woken: this chat's folder was removed.",
    "watch",
  );
});

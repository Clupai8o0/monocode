import { expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import type { PrEvent } from "../data/prWatchApi";
import { prCardOf, publishPrCards, setPrCardNote } from "./prCards";
import { deliverPrEvents, shouldWake, wakeNote } from "./prWake";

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
  const take = vi.fn(async () => wake());
  const ensureOpenSession = vi.fn(async (id: string) => sessions.find((row) => row.id === id) ?? chat({ id }));
  const submitSession = vi.fn(async () => true);
  const place = vi.fn(async () => "closed" as const);
  const onSettled = vi.fn();
  const note = (sessionId: string, text: string) => setPrCardNote(sessionId, text);
  const run = (events: PrEvent[], rows = sessions) =>
    deliverPrEvents(events, {
      sessions: rows,
      place,
      take,
      ensureOpenSession,
      submitSession,
      note,
      onSettled,
    });
  return { take, ensureOpenSession, submitSession, place, onSettled, run };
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
  const opened = chat();
  wakeRun.ensureOpenSession.mockResolvedValue(opened);
  await wakeRun.run([wake()]);
  expect(wakeRun.place).toHaveBeenCalledExactlyOnceWith("s1");
  expect(wakeRun.take).toHaveBeenCalledExactlyOnceWith("s1", "wake");
  expect(wakeRun.ensureOpenSession).toHaveBeenCalledExactlyOnceWith("s1");
  expect(wakeRun.submitSession).toHaveBeenCalledExactlyOnceWith(
    "s1",
    "PR #7 changed while you were waiting.",
    [],
  );
  expect(wakeRun.take.mock.invocationCallOrder[0]).toBeLessThan(
    wakeRun.ensureOpenSession.mock.invocationCallOrder[0]!,
  );
});

it("notes a failed send once and does not send again", async () => {
  const wakeRun = harness();
  wakeRun.submitSession.mockRejectedValueOnce(new Error("the turn was refused"));
  await wakeRun.run([wake()]);
  expect(wakeRun.submitSession).toHaveBeenCalledOnce();
  expect(prCardOf("s1")?.note).toBe(wakeNote("the turn was refused"));

  wakeRun.take.mockResolvedValue(null);
  await wakeRun.run([wake()]);
  expect(wakeRun.submitSession).toHaveBeenCalledOnce();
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

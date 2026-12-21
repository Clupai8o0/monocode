// @vitest-environment happy-dom
import { beforeEach, expect, it, vi } from "vitest";
import type { Session } from "../../sessions/model/session";
import { messageLog, resetMessageLogForTest } from "./messageLog";
import {
  recordHandbackMessage,
  sendCandidatesFrom,
  sendToAllAdapter,
  submitToSession,
} from "./sendCandidates";

beforeEach(() => {
  localStorage.clear();
  resetMessageLogForTest();
});

function chat(id: string, patch: Partial<Session> = {}): Session
{
  return {
    id,
    title: id,
    cwd: "/p",
    blocks: [{ id: `${id}-u`, role: "user", text: "hi" }],
    ...patch,
  } as unknown as Session;
}

const facts = { isMono: (id: string) => id === "mono", isOrchestration: () => false };

it("describes each open chat for the plan", () => {
  const [idle, busy, hidden, fresh, mono] = sendCandidatesFrom(
    [
      chat("idle"),
      chat("busy", { busy: true }),
      chat("hidden", { sidebarHidden: true }),
      chat("fresh", { blocks: [] }),
      chat("mono"),
    ],
    facts,
  );
  expect(idle).toMatchObject({ busy: false, hidden: false, started: true, mono: false });
  expect(busy.busy).toBe(true);
  expect(hidden.hidden).toBe(true);
  expect(fresh.started).toBe(false);
  expect(mono.mono).toBe(true);
});

it("sends once per request id and refuses busy or missing chats", async () => {
  const submit = vi.fn(() => true);
  const sessions = new Map([
    ["idle", chat("idle")],
    ["busy", chat("busy", { busy: true })],
    ["done", chat("done", { blocks: [{ id: "b", role: "user", text: "x", appRequestId: "r1" }] } as Partial<Session>)],
  ]);
  const deps = { session: (id: string) => sessions.get(id), submit };
  await expect(submitToSession(deps, "idle", "hello", "r0")).resolves.toBe(true);
  await expect(submitToSession(deps, "done", "hello", "r1")).resolves.toBe(true);
  await expect(submitToSession(deps, "busy", "hello", "r2")).rejects.toThrow("Busy");
  await expect(submitToSession(deps, "gone", "hello", "r3")).rejects.toThrow("no longer open");
  expect(submit).toHaveBeenCalledExactlyOnceWith("idle", "hello", "r0");
});

it("reads the sessions fresh each time it is asked", () => {
  let sessions = [chat("a")];
  const adapter = sendToAllAdapter(() => sessions, facts, () => true);
  expect(adapter.candidates().map((c) => c.id)).toEqual(["a"]);
  sessions = [chat("a"), chat("b")];
  expect(adapter.candidates().map((c) => c.id)).toEqual(["a", "b"]);
});

it("logs a delivered handback from worker to lead", () => {
  recordHandbackMessage(
    { workerId: "w", title: "Piece one", changed: "Added the chip." },
    "/p",
    { id: "lead", title: "Lead", cwd: "/p" },
  );
  expect(messageLog()[0]).toMatchObject({
    kind: "handback",
    from: { sessionId: "w", name: "Piece one" },
    to: { sessionId: "lead", name: "Lead" },
    text: "Added the chip.",
  });
});

it("refuses a chat that started waiting on the user after the plan was made", async () => {
  const submit = vi.fn(() => true);
  const asking = chat("asking", { pendingQuestion: { id: "q" } } as unknown as Partial<Session>);
  await expect(
    submitToSession({ session: () => asking, submit }, "asking", "hello", "r"),
  ).rejects.toThrow("waiting on you");
  expect(submit).not.toHaveBeenCalled();
});

it("checks the project wall on real paths right before sending", async () => {
  const submit = vi.fn(() => true);
  const blocked = vi.fn(async () => "Another project's walls keep it out");
  await expect(
    submitToSession({ session: () => chat("c"), submit, blocked }, "c", "hello", "r"),
  ).rejects.toThrow("walls");
  expect(submit).not.toHaveBeenCalled();
});

it("checks the chat again after the wall check, in case it changed meanwhile", async () => {
  const submit = vi.fn(() => true);
  let current = chat("c");
  const blocked = vi.fn(async () => {
    current = chat("c", { busy: true });
    return undefined;
  });
  await expect(
    submitToSession({ session: () => current, submit, blocked }, "c", "hello", "r"),
  ).rejects.toThrow("Busy");
  expect(submit).not.toHaveBeenCalled();
});

it("refuses a chat that moved to another project during the wall check", async () => {
  const submit = vi.fn(() => true);
  let current = chat("c");
  const blocked = vi.fn(async () => {
    current = chat("c", { cwd: "/elsewhere" });
    return undefined;
  });
  await expect(
    submitToSession({ session: () => current, submit, blocked }, "c", "hello", "r"),
  ).rejects.toThrow("another project");
  expect(submit).not.toHaveBeenCalled();
});

it("checks the wall from the project the batch started in", async () => {
  const blocked = vi.fn(async () => undefined);
  const adapter = sendToAllAdapter(() => [chat("c")], facts, () => true, blocked);
  await adapter.submit("c", "hello", "r", "/origin");
  expect(blocked).toHaveBeenCalledWith(expect.objectContaining({ id: "c" }), "/origin");
});

it("refuses a chat that joined an orchestration after the plan was made", async () => {
  const submit = vi.fn(() => true);
  const adapter = sendToAllAdapter(() => [chat("c")],
    { isMono: () => false, isOrchestration: () => true }, submit);
  await expect(adapter.submit("c", "hello", "r")).rejects.toThrow("orchestration");
  expect(submit).not.toHaveBeenCalled();
});

it("refuses a chat that switched checkout during the wall check", async () => {
  const submit = vi.fn(() => true);
  let current = chat("c", { worktreeCwd: "/p/wt-a" });
  const blocked = vi.fn(async () => {
    current = chat("c", { worktreeCwd: "/clients/wt-b" });
    return undefined;
  });
  await expect(
    submitToSession({ session: () => current, submit, blocked }, "c", "hello", "r"),
  ).rejects.toThrow("another project");
  expect(submit).not.toHaveBeenCalled();
});

import { describe, expect, it, vi } from "vitest";
import { planSendToAll, sendToAll, skippedLine, type SendCandidate } from "./sendToAll";

const isClient = (path: string) => path.startsWith("/work/");
const session = (id: string, flags: Partial<SendCandidate> = {}): SendCandidate =>
  ({ id, title: id, cwd: "/home", started: true, ...flags });

describe("planSendToAll", () => {
  const candidates = [
    session("a"),
    session("b", { cwd: "/other" }),
    session("c", { cwd: "/work/a" }),
    session("d", { cwd: "/work/b", busy: true }),
    session("hidden", { hidden: true, busy: true }),
  ];

  it.each([
    ["project", "/home/", ["a"]],
    ["project", undefined, []],
    ["all", undefined, ["a", "b"]],
    ["all", "/home", ["a", "b"]],
    ["all", "/work/a/", ["c"]],
  ] as const)("applies %s scope from %s before listing skips", (scope, project, expected) => {
    const plan = planSendToAll(candidates, scope, project, isClient);
    expect(plan.reach.map((s) => s.id)).toEqual(expected);
    expect(plan.skipped).toEqual([]);
    expect(skippedLine(plan)).toBe("");
  });

  it("keeps the first occurrence even when hidden, skipped or behind a wall", () => {
    const plan = planSendToAll([
      ...candidates, session("x", { busy: true }), session("x"), session("hidden"),
      session("c"), session("a", { busy: true }), session("a"),
    ], "project", "/home", isClient);
    expect(plan.reach).toEqual([session("a")]);
    expect(plan.skipped.map(({ session }) => session.id)).toEqual(["x"]);
  });

  it("lists only the first applicable reason, preserving candidate order", () => {
    const flags = { archived: true, mono: true, orchestration: true, needsInput: true, busy: true, draft: true, started: false };
    const rows = Object.keys(flags).map((key) => {
      const row = session(key, flags);
      Reflect.deleteProperty(flags, key);
      return row;
    });
    const plan = planSendToAll(rows, "project", "/home", isClient);
    expect(plan.reach).toEqual([]);
    expect(plan.skipped.map((s) => s.session)).toEqual(rows);
    expect(plan.skipped.map((s) => s.reason)).toEqual([
      "archived", "Mono", "orchestration", "needs input", "busy", "unsent draft", "not started",
    ]);
    expect(skippedLine(planSendToAll([
      session("a", { busy: true }), session("b", { draft: true }), session("c", { busy: true }),
    ], "all", "/home", isClient))).toBe("Skipped: 2 busy, 1 unsent draft");
  });

  it("plans 100 candidates in under 2 ms", () => {
    const rows = Array.from({ length: 100 }, (_, i) => session(String(i), { busy: i % 2 === 0 }));
    const start = performance.now();
    const plan = planSendToAll(rows, "project", "/home", isClient);
    const elapsed = performance.now() - start;
    expect(plan.reach).toHaveLength(50);
    expect(elapsed).toBeLessThan(2);
  });
});

it("submits sequentially with stable request ids, continuing after false and throws", async () => {
  const plan = planSendToAll(["a", "b", "b", "c"].map((id) => session(id)), "all", "/home", isClient);
  const submit = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("offline")).mockResolvedValueOnce(true);
  const pending = sendToAll(plan, "Hi", "batch", submit);
  expect(submit).toHaveBeenCalledTimes(1);
  expect(await pending).toEqual([
    { id: "a", ok: false, error: "It did not take the message" },
    { id: "b", ok: false, error: "offline" },
    { id: "c", ok: true },
  ]);
  expect(submit.mock.calls).toEqual(["a", "b", "c"].map((id) => [id, "Hi", `all-batch-${id}`]));
});

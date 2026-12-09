import { expect, it, vi } from "vitest";
import {
  claude,
  wire,
  events,
  providerEvents,
  watcher,
  input,
  emit,
  result,
  flush,
  start,
  job,
  TurnNotReadyError,
} from "./claudeSession.testkit";

it.each([false, true])("passes automatic effort eligibility at spawn (ephemeral: %s)", async (ephemeral) => {
  const turn = claude.sendClaudeTurn({ ...input({ ephemeral }), text: "hello" });
  await flush();
  result();
  await turn;
  expect(wire.effortAutos).toEqual([!ephemeral]);
});

it("settles at result with jobs alive, then routes the wake turn to the watcher", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  job();
  result();
  await turn;
  expect(claude.hasClaudeLiveWork("s")).toBe(true);
  expect(watcher.jobs).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "j", kind: "shell" }),
  ]);
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: "j",
    patch: { status: "completed" },
  });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: "j",
    status: "completed",
  });
  emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  emit({ type: "system", subtype: "init" });
  emit({
    type: "assistant",
    message: { content: [{ type: "text", text: "Job finished." }] },
  });
  result({ origin: { kind: "task-notification" }, num_turns: 1 });
  expect(watcher.turnStarted).toHaveBeenCalledExactlyOnceWith("job");
  expect(providerEvents).toContainEqual({
    type: "message.delta",
    text: "Job finished.",
  });
  expect(watcher.turnEnded).toHaveBeenCalledExactlyOnceWith({
    status: "completed",
  });
  expect(claude.hasClaudeLiveWork("s")).toBe(false);
});

it("holds queued results, rejects late steer and accepts provider follow-ups", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  let done = false;
  void turn.then(() => {
    done = true;
  });
  result({ queued_turn_count: 1 });
  await flush();
  expect(done).toBe(false);
  await claude.steerClaudeTurn({ ...input(), text: "steer" });
  result({ queued_turn_count: 0 });
  await turn;
  await expect(
    claude.steerClaudeTurn({ ...input(), text: "late" }),
  ).rejects.toBeInstanceOf(TurnNotReadyError);
  emit({
    type: "assistant",
    message: { content: [{ type: "text", text: "late message" }] },
  });
  expect(watcher.turnStarted).toHaveBeenCalledWith("follow-up");
  let joined = false;
  const send = claude
    .sendClaudeTurn({ ...input(), text: "join provider" })
    .then(() => {
      joined = true;
    });
  await flush();
  expect(joined).toBe(false);
  result();
  await send;
  expect(watcher.turnEnded).toHaveBeenCalledTimes(1);
});

it("interrupts only the turn and waits for its result while jobs survive", async () => {
  const { turn } = await start();
  job();
  let done = false;
  void turn.then(() => {
    done = true;
  });
  await claude.cancelClaudeTurn("s");
  await flush();
  expect(
    wire.sent
      .filter((f) => f.type === "control_request")
      .map((f) => f.request.subtype),
  ).toEqual(["initialize", "interrupt"]);
  expect(done).toBe(false);
  result({
    subtype: "error_during_execution",
    errors: ["Interrupted by user"],
  });
  await turn;
  expect(claude.hasClaudeLiveWork("s")).toBe(true);
});

it("stops one job through control and waits for Claude to remove it", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  job();
  result();
  await turn;
  await claude.stopClaudeJob("s", "j");
  expect(wire.sent.at(-1)?.request).toEqual({
    subtype: "stop_task",
    task_id: "j",
  });
  expect(claude.hasClaudeLiveWork("s")).toBe(true);
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: "j",
    status: "stopped",
  });
  expect(watcher.jobs).toHaveBeenLastCalledWith([]);
});

it("emits cost deltas for sent and provider turns and drops command echoes", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  emit({
    type: "user",
    message: {
      content: "<local-command-stdout>Set model to x</local-command-stdout>",
    },
  });
  result({ total_cost_usd: 0.002 });
  await turn;
  emit({ type: "system", subtype: "init" });
  result({ total_cost_usd: 0.0768 });
  emit({ type: "system", subtype: "init" });
  result({ total_cost_usd: 0.0793 });
  const costs = [...events, ...providerEvents].flatMap((e) =>
    e.type === "turn.metrics" ? [e.costUsd] : [],
  );
  expect(costs).toHaveLength(3);
  [0.002, 0.0748, 0.0025].forEach((cost, i) =>
    expect(costs[i]).toBeCloseTo(cost, 9),
  );
  expect(
    events.some((e) => JSON.stringify(e).includes("local-command-stdout")),
  ).toBe(false);
});

it("tracks inline-to-background flips and replaces the full job list", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  emit({
    type: "system",
    subtype: "task_started",
    task_id: "agent",
    task_type: "local_agent",
    description: "Explore",
  });
  expect(watcher.jobs).toHaveBeenLastCalledWith([]);
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: "agent",
    patch: { is_backgrounded: true },
  });
  expect(watcher.jobs).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "agent", kind: "agent" }),
  ]);
  emit({
    type: "system",
    subtype: "background_tasks_changed",
    tasks: [{ task_id: "monitor", task_type: "monitor", description: "Watch" }],
  });
  expect(watcher.jobs).toHaveBeenLastCalledWith([
    expect.objectContaining({ id: "monitor", kind: "other" }),
  ]);
  result();
  await turn;
});

it("drops unobserved provider output and balances a failed provider turn on exit", async () => {
  const { turn } = await start();
  result();
  await turn;
  const count = events.length;
  emit({
    type: "assistant",
    message: { content: [{ type: "text", text: "unobserved" }] },
  });
  result();
  expect(events).toHaveLength(count);
  claude.watchClaudeSession("s", watcher);
  emit({ type: "system", subtype: "init" });
  wire.exit(1);
  expect(watcher.turnEnded).toHaveBeenCalledExactlyOnceWith({
    status: "failed",
    error: "Claude Code exited",
  });
  expect(claude.hasClaudeLiveWork("s")).toBe(false);
});

it("reserves a starting turn before a simultaneous settings restart can replace its process", async () => {
  const turn = claude.sendClaudeTurn({ ...input(), text: "hello" });
  const settings = claude.applyClaudeSettings(
    input({ providerAccountId: "other" }),
  );
  await flush();
  expect(await settings).toMatchObject({ status: "deferred" });
  expect(wire.spawns).toHaveLength(1);
  expect(claude.hasClaudeLiveWork("s")).toBe(true);
  result();
  await turn;
});

it("keeps the job wake origin when completion waits behind another sent turn", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  job();
  result();
  await turn;
  const next = claude.sendClaudeTurn({ ...input(), text: "keep working" });
  await flush();
  emit({
    type: "system",
    subtype: "task_updated",
    task_id: "j",
    patch: { status: "completed" },
  });
  emit({
    type: "system",
    subtype: "task_notification",
    task_id: "j",
    status: "completed",
  });
  result();
  await next;
  emit({ type: "system", subtype: "init" });
  result({ num_turns: 1, origin: { kind: "task-notification" } });
  expect(watcher.turnStarted).toHaveBeenCalledExactlyOnceWith("job");
});

it("keeps a provider turn alive when an overlapping send cannot be written", async () => {
  claude.watchClaudeSession("s", watcher);
  const { turn } = await start();
  result();
  await turn;
  emit({ type: "system", subtype: "init" });
  wire.rejectUser = true;
  await expect(
    claude.sendClaudeTurn({ ...input(), text: "join" }),
  ).rejects.toThrow("write failed");
  expect(claude.hasClaudeLiveWork("s")).toBe(true);
  result();
  expect(watcher.turnEnded).toHaveBeenCalledExactlyOnceWith({
    status: "completed",
  });
});

it.each([undefined, "work"])(
  "transfers a parked conversation from %s before resuming under a different named account",
  async (account) => {
    const first = claude.sendClaudeTurn({
      ...input({ providerAccountId: account }),
      text: "remember",
    });
    await flush();
    result();
    await first;
    await claude.stopClaudeSession("s");
    const next = claude.sendClaudeTurn({
      ...input({ providerAccountId: "home" }),
      text: "recall",
    });
    await flush();
    expect(wire.spawns[1]).toContain("--resume");
    expect(wire.transfers).toEqual([
      ["claude", account ?? "default", "home", expect.any(String)],
    ]);
    result();
    await next;
  },
);

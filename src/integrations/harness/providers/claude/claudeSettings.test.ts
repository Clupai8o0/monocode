import { expect, it, vi } from "vitest";
import {
  claude,
  wire,
  events,
  input,
  emit,
  result,
  flush,
  start,
  job,
} from "./claudeSession.testkit";
import { setDangerGuard } from "../../core/dangerGuard";

it("applies model, context, flags and permission settings without respawning", async () => {
  const { turn } = await start();
  result();
  await turn;
  await expect(
    claude.applyClaudeSettings(
      input({
        model: "claude:opus-5",
        modelSettings: {
          context: "1m",
          effort: "ultracode",
          fast: "true",
          thinking: "true",
        },
        intent: "plan",
      }),
    ),
  ).resolves.toEqual({ status: "applied" });
  expect(wire.spawns).toHaveLength(1);
  const requests = wire.sent.map((f) => f.request);
  expect(requests).toContainEqual({
    subtype: "set_model",
    model: "claude-opus-5[1m]",
  });
  expect(requests).toContainEqual({
    subtype: "apply_flag_settings",
    settings: {
      effortLevel: "xhigh",
      ultracode: true,
      fastMode: true,
      alwaysThinkingEnabled: true,
    },
  });
  expect(requests).toContainEqual({
    subtype: "set_permission_mode",
    mode: "plan",
  });
  await claude.applyClaudeSettings(input({ runtimeMode: "full-access" }));
  expect(wire.sent.map((f) => f.request)).toContainEqual({
    subtype: "set_permission_mode",
    mode: "bypassPermissions",
  });
  expect(wire.spawns[0]).toContain("--allow-dangerously-skip-permissions");
  await claude.applyClaudeSettings(input());
  expect(wire.sent.map((f) => f.request)).toContainEqual({
    subtype: "apply_flag_settings",
    settings: {
      effortLevel: null,
      ultracode: false,
      fastMode: false,
      alwaysThinkingEnabled: false,
    },
  });
});

it("lowers a guarded session's access at once while its restart waits", async () => {
  setDangerGuard((sessionId) => sessionId === "s");
  try {
    const guarded = input({ runtimeMode: "full-access" });
    const turn = claude.sendClaudeTurn({ ...guarded, text: "hello" });
    await flush();
    // The restart that drops the launch rules waits for the turn; the lower
    // mode must not.
    // Also when another change (here the account) is what the restart is
    // named after.
    const lowered = input({
      runtimeMode: "auto-accept-edits",
      providerAccountId: "other",
    });
    expect(await claude.applyClaudeSettings(lowered)).toMatchObject({
      status: "deferred",
      reason: expect.stringContaining("active turn"),
    });
    expect(wire.spawns).toHaveLength(1);
    expect(wire.sent.map((f) => f.request?.subtype)).toContain(
      "set_permission_mode",
    );
    emit({
      type: "control_request",
      request_id: "bash_1",
      request: {
        subtype: "can_use_tool",
        tool_name: "Bash",
        tool_use_id: "bash_1",
        input: { command: "npm test" },
      },
    });
    await flush();
    expect(events.some((e) => e.type === "approval.requested")).toBe(true);
    expect(
      wire.sent.some((f) => f.response?.request_id === "bash_1"),
    ).toBe(false);
    result();
    await turn;
  } finally {
    setDangerGuard(() => false);
  }
});

it("defers an account restart until jobs finish, then resumes", async () => {
  const { turn } = await start();
  job();
  result();
  await turn;
  const changed = input({ providerAccountId: "other" });
  expect(await claude.applyClaudeSettings(changed)).toMatchObject({
    status: "deferred",
    reason: expect.stringContaining("1 background job"),
  });
  await claude.applyClaudeSettings(changed);
  expect(
    events.filter((e) => e.type === "status" && e.text.includes("waits for")),
  ).toHaveLength(1);
  expect(wire.spawns).toHaveLength(1);
  emit({ type: "system", subtype: "background_tasks_changed", tasks: [] });
  expect(await claude.applyClaudeSettings(changed)).toEqual({
    status: "applied",
  });
  expect(wire.spawns).toHaveLength(2);
  expect(wire.spawns[1]).toContain("--resume");
  const id = wire.spawns[0][wire.spawns[0].indexOf("--session-id") + 1];
  expect(wire.transfers).toEqual([["claude", undefined, "other", id]]);
});

it("waits for matching control responses and logs a timed out control", async () => {
  const { turn } = await start();
  result();
  await turn;
  vi.useFakeTimers();
  wire.ack = false;
  const apply = claude.applyClaudeSettings(input({ model: "claude:opus-5" }));
  const failed = expect(apply).rejects.toThrow(/set_model.*timed out/i);
  await flush();
  emit({
    type: "control_response",
    response: { subtype: "success", request_id: "unrelated" },
  });
  await vi.advanceTimersByTimeAsync(5000);
  await failed;
  const { report } = await import("../../../../platform/errors/report");
  expect(report).toHaveBeenCalledWith(expect.any(Error), "claude.control");
});

it("rejects a failed control response without changing the live model", async () => {
  const { turn } = await start();
  result();
  await turn;
  wire.ack = false;
  const apply = claude.applyClaudeSettings(input({ model: "claude:opus-5" }));
  const failed = expect(apply).rejects.toThrow("model unavailable");
  await flush();
  emit({
    type: "control_response",
    response: {
      subtype: "error",
      request_id: wire.sent.at(-1)?.request_id,
      error: "model unavailable",
    },
  });
  await failed;
  wire.ack = true;
  await claude.applyClaudeSettings(input({ model: "claude:opus-5" }));
  expect(
    wire.sent.filter((f) => f.request?.subtype === "set_model"),
  ).toHaveLength(2);
});

it("keeps a running plan turn in plan mode when the mode changes between sends", async () => {
  const turn = claude.sendClaudeTurn({
    ...input({ intent: "plan" }),
    text: "plan it",
  });
  await flush();
  await claude.applyClaudeSettings(input({ runtimeMode: "full-access" }));
  const modes = () =>
    wire.sent
      .map((f) => f.request)
      .filter((r) => r?.subtype === "set_permission_mode");
  expect(modes()).toEqual([]);
  result();
  await turn;
  // Between turns the chat's own mode applies again.
  await claude.applyClaudeSettings(input({ runtimeMode: "full-access" }));
  expect(modes()).toEqual([
    { subtype: "set_permission_mode", mode: "bypassPermissions" },
  ]);
});

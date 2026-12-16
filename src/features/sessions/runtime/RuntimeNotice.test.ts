// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newSession, type QueuedMessage } from "../model/session";
import {
  ensureRuntime,
  resetRuntimes,
  type AppTurnHooks,
} from "./appRuntimes";
import { RuntimeNotice } from "./RuntimeNotice";
import type { PortTurnResult, TurnSink } from "./runtimeTypes";

let container: HTMLDivElement;
let root: Root;

function createHarness() {
  const turns: {
    request: QueuedMessage;
    sink: TurnSink;
    finish: (result: PortTurnResult) => void;
  }[] = [];
  const hooks: AppTurnHooks = {
    startTurn: (_id, request, sink) =>
      new Promise((resolve) => {
        turns.push({ request, sink, finish: resolve });
      }),
    steerTurn: async () => undefined,
    cancelTurn: async () => undefined,
    killTurn: async () => undefined,
    respondApproval: () => undefined,
    respondQuestion: () => undefined,
    changed: () => undefined,
  };
  return { hooks, turns };
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetRuntimes();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  resetRuntimes();
  localStorage.clear();
  vi.unstubAllGlobals();
});

describe("RuntimeNotice", () => {
  it("hides a usage-limit runtime notice when the usage-limit banner is shown", async () => {
    const session = newSession("claude", "/project");
    const harness = createHarness();
    const runtime = ensureRuntime(session, () => harness.hooks);
    runtime.dispatch({
      type: "send",
      message: { id: "m1", text: "Hello", attachments: [] },
    });
    harness.turns[0].sink.accepted();
    harness.turns[0].sink.event({ type: "usage.limited" });
    harness.turns[0].finish({ status: "failed", error: "Usage limit reached" });
    await Promise.resolve();

    act(() => {
      root.render(
        createElement(RuntimeNotice, {
          sessionId: session.id,
          hasUsageLimit: false,
        }),
      );
    });
    expect(container.querySelector('[data-testid="runtime-notice"]')).not.toBeNull();

    act(() => {
      root.render(
        createElement(RuntimeNotice, {
          sessionId: session.id,
          hasUsageLimit: true,
        }),
      );
    });
    expect(container.querySelector('[data-testid="runtime-notice"]')).toBeNull();
  });

  it("hides a plain-error usage-limit crash when the usage-limit banner is shown", async () => {
    const session = newSession("codex", "/project");
    const harness = createHarness();
    const runtime = ensureRuntime(session, () => harness.hooks);
    runtime.dispatch({
      type: "send",
      message: { id: "m1", text: "Hello", attachments: [] },
    });
    harness.turns[0].sink.accepted();
    harness.turns[0].finish({
      status: "failed",
      error: "You've hit your usage limit.",
    });
    await Promise.resolve();

    act(() => {
      root.render(
        createElement(RuntimeNotice, {
          sessionId: session.id,
          hasUsageLimit: true,
        }),
      );
    });
    expect(container.querySelector('[data-testid="runtime-notice"]')).toBeNull();
  });

  it("keeps showing unrelated runtime failures even when usageLimit is set", async () => {
    const session = newSession("codex", "/project");
    const harness = createHarness();
    const runtime = ensureRuntime(session, () => harness.hooks);
    runtime.dispatch({
      type: "send",
      message: { id: "m1", text: "Hello", attachments: [] },
    });
    harness.turns[0].finish({
      status: "failed",
      error: "ENOENT: binary not found",
    });
    await Promise.resolve();

    act(() => {
      root.render(
        createElement(RuntimeNotice, {
          sessionId: session.id,
          hasUsageLimit: true,
        }),
      );
    });
    const notice = container.querySelector('[data-testid="runtime-notice"]');
    expect(notice).not.toBeNull();
    expect(notice?.textContent).toContain("ENOENT: binary not found");
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { newSession, type Session } from "../../sessions/model/session";
import { applyHarnessEvent } from "../../../integrations/harness/core/apply";
import type { RuntimeView } from "../model/needsYou";
import { useNeedsYou } from "./useNeedsYou";

const announce = vi.hoisted(() => vi.fn());
const views = new Map<string, RuntimeView>();
vi.mock("../../notifications/model/notifications", () => ({
  announceSessionNeeds: announce,
  isWindowFocused: () => false,
  subscribeWindowFocused: () => () => {},
}));
vi.mock("../../notifications/model/dockBadge", () => ({ syncDockBadge: vi.fn() }));
vi.mock("../../power/model/powerTimers", () => ({ powerTimer: () => () => {} }));
vi.mock("./runtimeViews", () => ({
  runtimeViews: () => views,
  subscribeRuntimeViews: () => () => {},
}));
vi.mock("../../sessions/runtime/appRuntimes", () => ({
  runtimeFor: (id: string) => views.has(id) ? { snapshot: () => views.get(id) } : undefined,
}));

let root: Root;
let count: number;
function Probe({ session }: { session: Session }) {
  count = useNeedsYou([session], undefined).count;
  return null;
}
async function render(session: Session) {
  await act(async () => root.render(createElement(Probe, { session })));
}
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  root = createRoot(document.createElement("div"));
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  views.clear();
  announce.mockClear();
});

it("announces a live OpenCode quota error once without a session runtime", async () => {
  const session = newSession("opencode", "/repo");
  await render(session);
  const limited = applyHarnessEvent(session, { type: "session.error", message: "Quota exhausted" });
  await render(limited);
  await render({ ...limited });
  expect(count).toBe(1);
  expect(announce).toHaveBeenCalledTimes(1);
  expect(announce).toHaveBeenCalledWith(limited, expect.objectContaining({ kind: "limit" }), false);
});

it("does not relight a dismissed limit after a separately fetched reset, but alerts for a new turn", async () => {
  const session = newSession("codex", "/repo");
  const at = Date.now() - 1000;
  const failure = (at: number): RuntimeView => ({
    phase: "failed", failure: { kind: "limit" }, queuePaused: false, heldCount: 0,
    lastEnding: { status: "failed", at, kind: "limit" },
  });
  views.set(session.id, failure(at));
  await render({ ...session, usageLimit: {} });
  expect(count).toBe(1);
  await render({ ...session, usageLimit: { resetsAt: at + 500 } });
  expect(count).toBe(0);
  await render(session);
  expect(count).toBe(0);
  expect(announce).toHaveBeenCalledTimes(1);
  views.set(session.id, failure(Date.now()));
  await render(session);
  expect(count).toBe(1);
  expect(announce).toHaveBeenCalledTimes(2);
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Block } from "../model/session";
import type { TurnSummary } from "../model/turnHistory";
import { RewindCodeAction } from "./RewindCodeConfirm";
import { TurnToolsContext, type TurnTools } from "./useSessionTurns";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

let container: HTMLDivElement;
let root: Root;

const summary = (rewindable = true): TurnSummary => ({
  turnId: "turn-1",
  startedAt: 1,
  finishedAt: 2,
  cwd: "/repo",
  head: "abc",
  files: 1,
  additions: 1,
  deletions: 0,
  error: null,
  active: false,
  rewindable,
});

const message = (extra: Partial<Block> = {}): Block => ({
  id: "msg-1",
  role: "user",
  text: "Fix it",
  checkpointTurnId: "turn-1",
  ...extra,
});

function render(block: Block, tools: Partial<TurnTools>) {
  const value: TurnTools = {
    sessionId: "chat-1",
    busy: false,
    turns: new Map([["turn-1", summary()]]),
    onRewindCode: vi.fn(async () => undefined),
    ...tools,
  };
  act(() => {
    root.render(
      createElement(
        TurnToolsContext.Provider,
        { value },
        createElement(RewindCodeAction, { block }),
      ),
    );
  });
  return value;
}

const trigger = () =>
  container.querySelector<HTMLButtonElement>("[data-rewind-code]");
const button = (label: string) =>
  [...document.querySelectorAll<HTMLButtonElement>("button")].find(
    (el) => el.textContent === label,
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("RewindCodeAction", () => {
  it("is hidden on a message without a checkpoint turn", () => {
    render(message({ checkpointTurnId: undefined }), {});
    expect(trigger()).toBeNull();
  });

  it("is hidden when the turn cannot be rewound or the pane has no handler", () => {
    render(message(), { turns: new Map([["turn-1", summary(false)]]) });
    expect(trigger()).toBeNull();
    render(message(), { onRewindCode: undefined });
    expect(trigger()).toBeNull();
    render(message(), { turns: null });
    expect(trigger()).toBeNull();
  });

  it("is disabled with a reason while the chat is busy", () => {
    render(message(), { busy: true });
    const el = trigger()!;
    expect(el.disabled).toBe(true);
    expect(el.title).toBe("Wait for the agent to finish this turn");
  });

  it("asks first, then rewinds to before this message", async () => {
    const tools = render(message(), {});
    expect(trigger()!.getAttribute("aria-label")).toBe("Rewind code to here");
    act(() => trigger()!.click());
    expect(document.body.textContent).toContain(
      "Put the files back to how they were before this message? Later changes are saved, so you can undo.",
    );
    await act(async () => {
      button("Rewind")!.click();
    });
    expect(tools.onRewindCode).toHaveBeenCalledWith("msg-1");
    expect(document.querySelector("[data-rewind-confirm]")).toBeNull();
  });

  it("shows the refusal inline and stays open", async () => {
    render(message(), {
      onRewindCode: vi.fn(async () => {
        throw new Error("Another chat is mid-turn in this folder");
      }),
    });
    act(() => trigger()!.click());
    await act(async () => {
      button("Rewind")!.click();
    });
    const alert = document.querySelector(
      "[data-rewind-confirm] [role='alert']",
    );
    expect(alert?.textContent).toBe("Another chat is mid-turn in this folder");
    act(() => button("Cancel")!.click());
    expect(document.querySelector("[data-rewind-confirm]")).toBeNull();
  });
});

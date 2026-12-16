// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { monoSessionCompletionMessage } from "../../monos/model/monoSessionCompletion";
import { MessageQueue } from "./MessageQueue";

let container: HTMLDivElement;
let root: Root;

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

it("expands and collapses queued message text on click", () => {
  const long = "line one\nline two\nline three";
  act(() => {
    root.render(
      createElement(MessageQueue, {
        messages: [{ id: "m1", text: long, attachments: [] }],
        onEdit: vi.fn(),
        onDelete: vi.fn(),
      }),
    );
  });
  const btn =
    container.querySelector<HTMLButtonElement>(
      "[data-message-queue-card] button.text-left",
    )!;
  expect(btn.className).toContain("truncate");
  act(() => btn.click());
  expect(btn.className).toContain("whitespace-pre-wrap");
  act(() => btn.click());
  expect(btn.className).toContain("truncate");
});

it("sends the selected message during the current turn", () => {
  const onSteer = vi.fn();
  act(() =>
    root.render(
      createElement(MessageQueue, {
        messages: [{ id: "m1", text: "Also check this", attachments: [] }],
        onSteer,
      }),
    ),
  );
  const label = "Send during the current turn instead of waiting";
  const button = container.querySelector<HTMLButtonElement>(
    `button[aria-label="${label}"]`,
  )!;
  expect(button?.textContent?.trim()).toBe("Send now");
  expect(button.title).toBe(label);
  act(() => button.click());
  expect(onSteer).toHaveBeenCalledWith("m1");
});

it("labels a pending completion and offers removal without editing or steering it", () => {
  const message = monoSessionCompletionMessage({
    sessionId: "worker",
    requestId: "app-mono-monitor",
    project: "/code/project",
    prompt: "Review",
    session: undefined,
    outcome: { status: "completed", text: "Done" },
  });
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    createElement(MessageQueue, {
      messages: [message],
      onSteer: vi.fn(),
      onEdit: vi.fn(),
      onDelete: vi.fn(),
      variant: "messages",
    }),
  );
  expect(container.textContent).toContain("Session completed: Agent session");
  expect(container.textContent).not.toContain(
    "MonoCode completion notification",
  );
  expect(container.textContent).not.toContain("Send now");
  expect(
    container.querySelector<HTMLButtonElement>(
      '[aria-label="Edit queued message"]',
    )?.disabled,
  ).toBe(true);
  expect(
    container.querySelector('[aria-label="Remove queued message"]'),
  ).not.toBeNull();
});

it("labels a combined report without exposing the app prompt", () => {
  const message = monoSessionCompletionMessage({
    sessionId: "worker",
    requestId: "request",
    project: "/code/project",
    prompt: "Review",
    outcome: { status: "completed", text: "Done" },
  });
  message.monoSessionCompletion!.sessionCount = 3;
  const markup = renderToStaticMarkup(
    createElement(MessageQueue, { messages: [message] }),
  );
  expect(markup).toContain("3 sessions finished");
  expect(markup).not.toContain("MonoCode completion notification");
});

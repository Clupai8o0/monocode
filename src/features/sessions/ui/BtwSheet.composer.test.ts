// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ADD_TO_CHAT_EVENT } from "../model/quoteDraft";
import { resetTaskPicks } from "../model/taskPicks";
import type { Block } from "../model/session";
import { BtwSheet, useBtwConversation, type BtwConversation } from "./BtwSheet";

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn(async (_command: string) => []),
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({ onDragDropEvent: async () => () => {} }),
}));

let container: HTMLDivElement;
let root: Root;
let btw: BtwConversation;
const submit = vi.fn();

function Sheet({ blocks }: { blocks: Block[] }) {
  btw = useBtwConversation({
    available: true,
    blocks,
    harness: "claude",
    onSubmit: submit,
    onRetry: vi.fn(),
  });
  return createElement(BtwSheet, { btw });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  resetTaskPicks();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
});

it("routes task picks to their side question without sending an event to the main chat", async () => {
  const blocks: Block[] = [
    {
      id: "u1",
      role: "user",
      text: "first",
      durationMs: 1000,
      btwThreads: [
        {
          id: "side",
          sourceEndBlockId: "a1",
          createdAt: 1,
          updatedAt: 2,
          status: "ready",
          harness: "claude",
          messages: [
            { id: "q", role: "user", text: "What next?", createdAt: 1 },
            {
              id: "answer",
              role: "assistant",
              text: "- [ ] Run tests",
              createdAt: 2,
            },
          ],
        },
      ],
    },
    { id: "a1", role: "assistant", text: "done" },
  ];
  const onAdd = vi.fn();
  window.addEventListener(ADD_TO_CHAT_EVENT, onAdd);
  try {
    await act(async () => root.render(createElement(Sheet, { blocks })));
    await act(async () => void btw.openWith("Other tab", { draft: true }));
    const other = btw.activeTabId!;
    await act(async () => btw.selectTab("side"));
    const toggle = () =>
      act(async () => {
        container.querySelector<HTMLInputElement>("input.task-pick")!.click();
      });
    await toggle();
    expect(container.querySelector("textarea")?.value).toBe("Run tests");
    await act(async () => btw.selectTab(other));
    expect(container.querySelector("textarea")?.value).toBe("Other tab");
    await act(async () => btw.selectTab("side"));
    await toggle();
    expect(container.querySelector("textarea")?.value).toBe("");
    expect(onAdd).not.toHaveBeenCalled();
  } finally {
    window.removeEventListener(ADD_TO_CHAT_EVENT, onAdd);
  }
});

it("keeps a large paste inline when sending a text-only side question", async () => {
  const blocks: Block[] = [
    { id: "u1", role: "user", text: "first", durationMs: 1000 },
    { id: "a1", role: "assistant", text: "done" },
  ];
  await act(async () => root.render(createElement(Sheet, { blocks })));
  await act(async () => void btw.openWith("Explain this", { draft: true }));
  const textarea = container.querySelector("textarea")!;
  const log = "x".repeat(40 * 1024);
  const paste = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(paste, "clipboardData", {
    value: {
      getData: (type: string) => (type === "text/plain" ? log : ""),
      files: [],
      items: [],
    },
  });
  act(() => {
    textarea.dispatchEvent(paste);
  });
  expect(paste.defaultPrevented).toBe(false);
  // happy-dom does not perform the browser's default paste.
  await act(async () => {
    textarea.value += log;
    textarea.dispatchEvent(new Event("input", { bubbles: true }));
    textarea.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    );
  });
  expect(submit.mock.calls[0]?.[3]).toBe("Explain this" + log);
  expect(invoke.mock.calls.map(([command]) => command)).not.toContain(
    "write_attachment",
  );
});

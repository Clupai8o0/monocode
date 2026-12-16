// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Composer } from "./Composer";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));

vi.mock("@tauri-apps/api/core", () => ({ invoke }));
vi.mock("@tauri-apps/api/webview", () => ({
  getCurrentWebview: () => ({
    onDragDropEvent: async () => () => undefined,
  }),
}));

let container: HTMLDivElement;
let root: Root;
let submit: ReturnType<typeof vi.fn>;

function renderComposer(props: Record<string, unknown> = {}) {
  act(() => {
    root.render(
      createElement(Composer, {
        focused: false,
        harness: "codex",
        model: "",
        runtimeMode: "supervised",
        executionCwd: "/repo",
        hideTopBar: true,
        onFocus: vi.fn(),
        onCwdChange: vi.fn(),
        onModelChange: vi.fn(),
        onRuntimeModeChange: vi.fn(),
        onSubmit: submit,
        ...props,
      }),
    );
  });
  return container.querySelector("textarea")!;
}

function dispatchTextPaste(target: HTMLTextAreaElement, text: string) {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  Object.defineProperty(event, "clipboardData", {
    value: {
      getData: (type: string) => (type === "text/plain" ? text : ""),
      files: [],
      items: [],
    },
  });
  act(() => {
    target.dispatchEvent(event);
  });
  return event;
}

async function settleUntil(check: () => boolean, what: string) {
  for (let waited = 0; waited < 2000; waited += 10) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    if (check()) return;
  }
  throw new Error(`Timed out waiting for ${what}.`);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  submit = vi.fn();
  invoke.mockReset();
  invoke.mockImplementation(
    async (command: string, args?: { name?: string }) => {
      if (command === "write_attachment") {
        return `/tmp/monocode-attachments/${args?.name ?? "pasted-text.txt"}`;
      }
      return [];
    },
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Composer large paste", () => {
  it("cancels a pending send when the paste cannot be written and lets the user retry", async () => {
    const textarea = renderComposer({ initialDraft: "Explain this log" });
    let failWrite!: () => void;
    invoke.mockImplementationOnce(
      () => new Promise((_, reject) => {
        failWrite = () => reject(new Error("disk full"));
      }),
    );
    const pasteAndSend = () => {
      dispatchTextPaste(textarea, "x".repeat(40 * 1024));
      act(() => {
        textarea.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
        );
      });
    };
    pasteAndSend();
    await settleUntil(() => !!failWrite, "pending write");
    expect(submit).not.toHaveBeenCalled();
    await act(async () => failWrite());
    expect(submit).not.toHaveBeenCalled();
    expect(textarea.value).toBe("Explain this log");
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not attach the pasted text.",
    );

    pasteAndSend();
    await settleUntil(() => submit.mock.calls.length > 0, "retry");
    expect(submit).toHaveBeenCalledOnce();
    expect(submit.mock.calls[0][1]).toMatchObject([{ name: "pasted-text.txt" }]);
  });

  it("turns a 40 KB paste into an attachment with a note and lets the user paste as text instead", async () => {
    const bigText = `Stack trace from server worker\n${"x".repeat(40 * 1024)}`;
    const textarea = renderComposer();
    const event = dispatchTextPaste(textarea, bigText);

    expect(event.defaultPrevented).toBe(true);
    expect(textarea.value).toBe("");

    await settleUntil(
      () => container.querySelector("[data-large-paste]") !== null,
      "large paste note",
    );

    const removeButtons = container.querySelectorAll<HTMLButtonElement>(
      '[aria-label^="Remove "]',
    );
    expect(removeButtons).toHaveLength(1);
    expect(removeButtons[0].getAttribute("aria-label")).toBe(
      "Remove pasted-text.txt",
    );
    const write = invoke.mock.calls.find(
      ([command]) => command === "write_attachment",
    );
    expect(write?.[1].name).toBe("pasted-text.txt");
    expect(textarea.value).toBe("");

    const note = container.querySelector("[data-large-paste]")!;
    expect(note.textContent).toContain("40 KB pasted as a file");
    expect(note.querySelector("code")?.textContent).toBe(
      "Stack trace from server worker",
    );

    const button = Array.from(note.querySelectorAll("button")).find(
      (el) => el.textContent === "Paste as text instead",
    );
    expect(button).toBeDefined();

    act(() => {
      button!.click();
    });

    expect(textarea.value).toBe(bigText);
    expect(container.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(
      0,
    );
    expect(container.querySelector("[data-large-paste]")).toBeNull();
  });

  it("hides the note when the chip is removed or the draft is reset", async () => {
    const bigText = `Build log output\n${"y".repeat(40 * 1024)}`;
    const textarea = renderComposer();
    dispatchTextPaste(textarea, bigText);

    await settleUntil(
      () => container.querySelector("[data-large-paste]") !== null,
      "large paste note",
    );

    act(() => {
      container
        .querySelector<HTMLButtonElement>('[aria-label^="Remove "]')!
        .click();
    });

    expect(container.querySelector("[data-large-paste]")).toBeNull();
    expect(textarea.value).toBe("");

    dispatchTextPaste(textarea, bigText);
    await settleUntil(
      () => container.querySelector("[data-large-paste]") !== null,
      "second large paste note",
    );

    renderComposer({ initialDraft: "", draftResetToken: 1 });
    expect(container.querySelector("[data-large-paste]")).toBeNull();
  });

  it("leaves a 10 KB paste to the textarea as before", async () => {
    const smallText = `Short paste\n${"z".repeat(10 * 1024)}`;
    const textarea = renderComposer();
    const event = dispatchTextPaste(textarea, smallText);

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    expect(event.defaultPrevented).toBe(false);
    expect(invoke).not.toHaveBeenCalled();
    expect(container.querySelector("[data-large-paste]")).toBeNull();
    expect(container.querySelectorAll('[aria-label^="Remove "]')).toHaveLength(
      0,
    );
  });
});

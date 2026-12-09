// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  ADD_TO_CHAT_EVENT,
  type AddToChatRequest,
} from "../model/quoteDraft";
import { resetTaskPicks } from "../model/taskPicks";
import { AgentMarkdown } from "./AgentMarkdown";
import { TaskPicksReply } from "./TaskPicks";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  resetTaskPicks();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  resetTaskPicks();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("TaskPicksReply", () => {
  it("dispatches line and removeLine add-to-chat events with sessionId when ticking and unticking", () => {
    const events: AddToChatRequest[] = [];
    const onAdd = (event: Event) => {
      events.push((event as CustomEvent<AddToChatRequest>).detail);
    };
    window.addEventListener(ADD_TO_CHAT_EVENT, onAdd);

    try {
      act(() => {
        root.render(
          createElement(
            TaskPicksReply,
            { blockId: "reply-1", sessionId: "session-9", streaming: false },
            createElement(AgentMarkdown, {
              text: "- [ ] Add unit tests\n- [x] Update `README.md` and [docs](https://example.com)",
            }),
          ),
        );
      });

      const boxes = Array.from(
        container.querySelectorAll<HTMLInputElement>("input.task-pick"),
      );
      expect(boxes).toHaveLength(2);
      expect(boxes[0].getAttribute("aria-label")).toBe("Add unit tests");
      expect(boxes[0].checked).toBe(false);
      expect(boxes[0].disabled).toBe(false);
      expect(boxes[1].checked).toBe(true);

      // Tick the first checkbox.
      act(() => {
        boxes[0].click();
      });
      expect(boxes[0].checked).toBe(true);
      expect(events).toEqual([
        { text: "Add unit tests", mode: "line", sessionId: "session-9" },
      ]);

      // Untick the first checkbox.
      act(() => {
        boxes[0].click();
      });
      expect(boxes[0].checked).toBe(false);
      expect(events).toEqual([
        { text: "Add unit tests", mode: "line", sessionId: "session-9" },
        { text: "Add unit tests", mode: "removeLine", sessionId: "session-9" },
      ]);

      // Clicking the list item's text toggles its checkbox.
      const firstItem = boxes[0].closest("li")!;
      act(() => {
        firstItem.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(boxes[0].checked).toBe(true);
      expect(events).toHaveLength(3);

      // Clicking inline code or a link inside the item does not toggle the checkbox.
      const codeEl = container.querySelector("code")!;
      act(() => {
        codeEl.dispatchEvent(new MouseEvent("click", { bubbles: true }));
      });
      expect(boxes[1].checked).toBe(true);
      expect(events).toHaveLength(3);
    } finally {
      window.removeEventListener(ADD_TO_CHAT_EVENT, onAdd);
    }
  });

  it("disables checkboxes while streaming", () => {
    act(() => {
      root.render(
        createElement(
          TaskPicksReply,
          { blockId: "reply-2", sessionId: "session-9", streaming: true },
          createElement(AgentMarkdown, {
            text: "- [ ] Pending item",
            streaming: true,
            revealOnMount: false,
          }),
        ),
      );
    });

    const box = container.querySelector<HTMLInputElement>("input.task-pick");
    expect(box).not.toBeNull();
    expect(box!.disabled).toBe(true);
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setSessionRefSources } from "../model/sessionRefs";
import { AgentMarkdown } from "./AgentMarkdown";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  setSessionRefSources([]);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  setSessionRefSources([]);
  vi.unstubAllGlobals();
});

describe("SessionRefLink in AgentMarkdown", () => {
  it("renders a known session id or backticked title as a button that opens the session and keeps unknown mentions as plain text", () => {
    const opened: string[] = [];
    const onOpen = (event: Event) => {
      const id = (event as CustomEvent<{ sessionId?: string }>).detail
        ?.sessionId;
      if (id) opened.push(id);
    };
    window.addEventListener("monocode:open-session", onOpen);

    try {
      setSessionRefSources([
        { id: "a1b2c3d4-5555-6666-7777-888899990000", title: "Fix login bug" },
      ]);

      act(() => {
        root.render(
          createElement(AgentMarkdown, {
            text: "See a1b2c3d4, `Fix login bug`, and unknown-name plus `unknown code`.",
          }),
        );
      });

      const buttons = Array.from(
        container.querySelectorAll<HTMLButtonElement>(
          "button[data-session-ref]",
        ),
      );
      expect(buttons).toHaveLength(2);
      expect(buttons[0].textContent).toBe("a1b2c3d4");
      expect(buttons[0].title).toBe("Open session Fix login bug");
      expect(buttons[1].textContent).toBe("Fix login bug");
      expect(buttons[1].closest("code")).not.toBeNull();

      // Unknown mentions remain plain text without a button.
      expect(container.textContent).toContain("unknown-name");
      expect(container.textContent).toContain("unknown code");

      act(() => {
        buttons[0].click();
        buttons[1].click();
      });

      expect(opened).toEqual([
        "a1b2c3d4-5555-6666-7777-888899990000",
        "a1b2c3d4-5555-6666-7777-888899990000",
      ]);
    } finally {
      window.removeEventListener("monocode:open-session", onOpen);
    }
  });
});

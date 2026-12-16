// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HandbackMeta } from "../model/sessionHandback";
import { HandbackCard } from "./HandbackCard";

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

describe("HandbackCard", () => {
  it("renders title, branch, check badge, body, and risks", () => {
    const meta: HandbackMeta = {
      workerId: "worker-42",
      title: "Split model effort chip",
      branch: "feat/effort-chip",
      checkName: "vitest",
      check: "passed",
      checkDetail: "12 tests passed",
      changed: "Extracted EffortMenu and split the model chip trigger.",
      risks: "Check narrow composer toolbar widths.",
      outcome: "done",
      at: 1700000000000,
    };

    act(() => {
      root.render(<HandbackCard meta={meta} />);
    });

    const card = container.querySelector<HTMLElement>("[data-handback-card]");
    expect(card).not.toBeNull();
    expect(card?.getAttribute("data-worker-id")).toBe("worker-42");
    expect(card?.textContent).toContain("Handback");
    expect(card?.textContent).toContain("Split model effort chip");
    expect(card?.textContent).toContain("Check passed");
    expect(card?.querySelector("code")?.textContent).toBe("feat/effort-chip");
    expect(card?.textContent).toContain("12 tests passed");
    expect(card?.textContent).toContain(
      "Extracted EffortMenu and split the model chip trigger.",
    );
    expect(card?.textContent).toContain(
      "Risks: Check narrow composer toolbar widths.",
    );
    expect(card?.textContent).not.toContain("Turn failed");
    expect(card?.textContent).not.toContain("Turn stopped");

    const badge = [...card!.querySelectorAll("span")].find(
      (el) => el.textContent === "Check passed",
    );
    expect(badge?.getAttribute("title")).toBe("vitest");
  });

  it.each(["/repo", "remote://machine/repo-worktrees/lead"])("dispatches both actions in the worker's environment from %s", (cwd) => {
    const meta: HandbackMeta = {
      workerId: "worker-99",
      title: "Fix parser edge case",
      check: "failed",
      outcome: "failed",
      at: 1700000000001,
    };

    const opened: unknown[] = [];
    const reviewed: unknown[] = [];
    const onOpen = (event: Event) =>
      opened.push((event as CustomEvent).detail);
    const onReview = (event: Event) =>
      reviewed.push((event as CustomEvent).detail);
    window.addEventListener("monocode:open-session", onOpen);
    window.addEventListener("monocode:review-session-diff", onReview);

    try {
      act(() => {
        root.render(<HandbackCard meta={meta} cwd={cwd} />);
      });

      const card = container.querySelector<HTMLElement>("[data-handback-card]")!;
      expect(card.textContent).toContain("Check failed");
      expect(card.textContent).toContain("Turn failed");

      const buttons = [...card.querySelectorAll<HTMLButtonElement>("button")];
      const openButton = buttons.find((btn) => btn.textContent === "Open tab")!;
      const reviewButton = buttons.find(
        (btn) => btn.textContent === "Review diff",
      )!;

      act(() => openButton.click());
      act(() => reviewButton.click());

      const target = cwd === "/repo"
        ? { sessionId: "worker-99" }
        : { sessionId: "worker-99", environmentId: "machine" };
      expect(opened).toEqual([target]);
      expect(reviewed).toEqual([target]);
    } finally {
      window.removeEventListener("monocode:open-session", onOpen);
      window.removeEventListener("monocode:review-session-diff", onReview);
    }
  });

  it("renders Turn stopped and Check not reported when stopped without a check", () => {
    const meta: HandbackMeta = {
      workerId: "worker-7",
      title: "Draft migration",
      check: "not reported",
      outcome: "stopped",
      at: 1700000000002,
    };

    act(() => {
      root.render(<HandbackCard meta={meta} />);
    });

    const card = container.querySelector<HTMLElement>("[data-handback-card]")!;
    expect(card.textContent).toContain("Check not reported");
    expect(card.textContent).toContain("Turn stopped");
  });
});

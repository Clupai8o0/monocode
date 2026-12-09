// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import {
  dayKey,
  daysFrom,
  type Contribution,
} from "../model/monoContributions";
import { MonoCalendar } from "./MonoCalendar";

const NOW = new Date(2026, 9, 30, 12, 0, 0).getTime();

function at(daysAgo: number, hour = 12): number {
  const date = new Date(NOW);
  return new Date(
    date.getFullYear(),
    date.getMonth(),
    date.getDate() - daysAgo,
    hour,
    0,
    0,
  ).getTime();
}

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      disconnect() {}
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

it("renders day squares with data-day and data-count, totals, and streak", () => {
  const items: Contribution[] = [
    {
      sessionId: "s1",
      kind: "commit",
      reference: "c1",
      at: at(0, 9),
      additions: 12,
      deletions: 4,
    },
    {
      sessionId: "s1",
      kind: "review",
      reference: "acme/app#1",
      at: at(1, 10),
      additions: 0,
      deletions: 0,
    },
  ];
  const days = daysFrom(items, NOW, [at(0, 11), at(0, 14), at(2, 15)]);

  act(() => {
    root.render(createElement(MonoCalendar, { days, color: "#4ade80" }));
  });

  const calendar = container.querySelector("[data-mono-calendar]")!;
  expect(calendar).not.toBeNull();
  expect(calendar.textContent).toContain("5 contributions in the last 6 months");
  expect(calendar.textContent).toContain("Streak: 3 days");

  const today = calendar.querySelector<HTMLButtonElement>(
    `[data-day="${dayKey(at(0))}"]`,
  )!;
  const yesterday = calendar.querySelector<HTMLButtonElement>(
    `[data-day="${dayKey(at(1))}"]`,
  )!;
  const earlier = calendar.querySelector<HTMLButtonElement>(
    `[data-day="${dayKey(at(10))}"]`,
  )!;

  expect(today.getAttribute("data-count")).toBe("3");
  expect(Number(today.getAttribute("data-level"))).toBeGreaterThan(0);
  expect(yesterday.getAttribute("data-count")).toBe("1");
  expect(earlier.getAttribute("data-count")).toBe("0");
  expect(earlier.getAttribute("data-level")).toBe("0");

  // Squares are keyboard focusable and expose date + counts in title and status.
  expect(today.tagName).toBe("BUTTON");
  expect(today.title).toContain("3 contributions");
  act(() => {
    today.focus();
  });
  const status = calendar.querySelector('[role="status"]');
  expect(status?.textContent).toContain("Commits");
  expect(status?.textContent).toContain("Turns");
});

it("keeps the latest weeks when measured in a narrow container", () => {
  let resizeCallback: (() => void) | undefined;
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(cb: () => void) {
        resizeCallback = cb;
      }
      observe() {}
      disconnect() {}
    },
  );
  const days = daysFrom([], NOW, [at(0)]);

  act(() => {
    root.render(createElement(MonoCalendar, { days, color: "#60a5fa" }));
  });

  const calendar = container.querySelector<HTMLDivElement>(
    "[data-mono-calendar]",
  )!;
  const fullCount = calendar.querySelectorAll("[data-day]").length;
  expect(fullCount).toBe(days.length);

  Object.defineProperty(calendar, "clientWidth", {
    configurable: true,
    value: 90,
  });
  act(() => {
    resizeCallback?.();
  });

  const narrowSquares = calendar.querySelectorAll("[data-day]");
  expect(narrowSquares.length).toBeLessThan(fullCount);
  expect(
    calendar.querySelector(`[data-day="${dayKey(at(0))}"]`),
  ).not.toBeNull();
});

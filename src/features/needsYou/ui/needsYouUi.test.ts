import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { NeedsYouButton } from "./NeedsYouButton";
import { NeedsYouListContent, type NeedsListRow } from "./NeedsYouList";
import { NEEDS_LOOK } from "./needsLook";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

function button(count: number, doneCount = 0) {
  return renderToStaticMarkup(
    createElement(NeedsYouButton, {
      count,
      doneCount,
      open: false,
      onClick: vi.fn(),
    }),
  );
}

describe("NeedsYouButton", () => {
  it("shows no pill and says nothing is waiting at 0", () => {
    const html = button(0);
    expect(html).toContain('aria-label="Needs you: nothing waiting"');
    expect(html).toContain('data-needs-count="0"');
    expect(html).toContain("data-needs-you-button");
    expect(html).not.toContain("data-needs-pill");
    expect(html).not.toContain("data-needs-done-dot");
  });

  it("shows the count at 1", () => {
    const html = button(1);
    expect(html).toContain('aria-label="Needs you: 1"');
    expect(html).toMatch(/data-needs-pill=""[^>]*>1<\/span>/);
  });

  it("caps the pill at 9+", () => {
    const html = button(12, 3);
    expect(html).toContain('aria-label="Needs you: 12, 3 done"');
    expect(html).toContain('data-needs-count="12"');
    expect(html).toMatch(/data-needs-pill=""[^>]*>9\+<\/span>/);
  });

  it("shows the done dot only when nothing is waiting", () => {
    const idle = button(0, 3);
    expect(idle).toContain('aria-label="Needs you: nothing waiting, 3 done"');
    expect(idle).toContain("data-needs-done-dot");
    expect(idle).not.toContain("data-needs-pill");
    expect(button(2, 3)).not.toContain("data-needs-done-dot");
  });
});

describe("NeedsYouListContent", () => {
  const rows: NeedsListRow[] = [
    {
      key: "a|approval|1",
      sessionId: "a",
      title: "Fix the login",
      projectName: "monocode",
      kind: "approval",
    },
    {
      key: "b|question|2",
      sessionId: "b",
      title: "Pick a colour",
      projectName: "glow-up",
      kind: "question",
    },
    {
      key: "c|failed",
      sessionId: "c",
      title: "Port the parser",
      projectName: "yap",
      kind: "failed",
    },
    {
      key: "d|done",
      sessionId: "d",
      title: "Write tests",
      projectName: "yap",
      kind: "done",
    },
  ];

  it("lists rows in order with their kind and labels", () => {
    const html = renderToStaticMarkup(
      createElement(NeedsYouListContent, {
        rows,
        onOpen: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(html).toContain("data-needs-you-list");
    const kinds = [...html.matchAll(/data-needs-row="([a-z]+)"/g)].map(
      (match) => match[1],
    );
    expect(kinds).toEqual(["approval", "question", "failed", "done"]);
    const titles = rows.map((row) => html.indexOf(row.title));
    expect(titles.every((at) => at >= 0)).toBe(true);
    expect([...titles].sort((a, b) => a - b)).toEqual(titles);
    for (const row of rows) {
      expect(html).toContain(row.projectName);
      expect(html).toContain(NEEDS_LOOK[row.kind].label);
    }
    expect(html).toContain("Has a question");
    expect(html).toContain("text-red-400");
    expect(html).not.toContain("Nothing needs you.");
  });

  it("offers Clear only when a row can be cleared", () => {
    const list = (shown: NeedsListRow[], onClear?: () => void) =>
      renderToStaticMarkup(
        createElement(NeedsYouListContent, {
          rows: shown,
          onOpen: vi.fn(),
          onClose: vi.fn(),
          onClear,
        }),
      );
    expect(list(rows, vi.fn())).toContain("data-needs-clear");
    // An approval and a question wait on an answer: nothing to clear.
    expect(list(rows.slice(0, 2), vi.fn())).not.toContain("data-needs-clear");
    expect(list([], vi.fn())).not.toContain("data-needs-clear");
    expect(list(rows)).not.toContain("data-needs-clear");
  });

  it("shows waited time and request preview on a row", () => {
    const now = 1_800_000_000_000;
    vi.spyOn(Date, "now").mockReturnValue(now);
    const html = renderToStaticMarkup(
      createElement(NeedsYouListContent, {
        rows: [
          {
            ...rows[0],
            since: now - 5 * 60_000,
            preview: "Run npm test in src/",
          },
        ],
        onOpen: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    vi.restoreAllMocks();
    expect(html).toContain("5m");
    expect(html).toContain("Run npm test in src/");
  });

  it("says so when nothing needs you", () => {
    const html = renderToStaticMarkup(
      createElement(NeedsYouListContent, {
        rows: [],
        onOpen: vi.fn(),
        onClose: vi.fn(),
      }),
    );
    expect(html).toContain("Nothing needs you.");
    expect(html).not.toContain("data-needs-row");
  });
});

describe("NEEDS_LOOK", () => {
  it("labels and colours every kind", () => {
    expect(NEEDS_LOOK.approval.label).toBe("Needs approval");
    expect(NEEDS_LOOK.limit.label).toBe("Usage limit");
    expect(NEEDS_LOOK.held.label).toBe("Queue paused");
    expect(NEEDS_LOOK.failed.className).toBe("text-red-400");
    expect(NEEDS_LOOK.held.className).toBe("text-content/60");
    expect(NEEDS_LOOK.done.className).toBe("text-emerald-400");
  });
});

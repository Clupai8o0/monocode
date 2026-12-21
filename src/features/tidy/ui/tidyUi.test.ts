// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { CloseBadge } from "./CloseBadge";
import { TidyButton } from "./TidyButton";
import { TidyPanel, TidyPanelContent, type TidyRow } from "./TidyPanel";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

function badge(state: Parameters<typeof CloseBadge>[0]["state"]) {
  return renderToStaticMarkup(createElement(CloseBadge, { state }));
}

describe("CloseBadge", () => {
  it("shows safe with no title", () => {
    const html = badge({ kind: "safe", detail: "" });
    expect(html).toContain('data-close-badge="safe"');
    expect(html).toContain("Safe to close");
    expect(html).toContain("text-emerald-400");
    expect(html).not.toContain("title=");
  });

  it("shows handover with the path as title", () => {
    const html = badge({ kind: "handover", detail: "/r/.claude/handoff.md" });
    expect(html).toContain('data-close-badge="handover"');
    expect(html).toContain(">Handover<");
    expect(html).toContain('title="/r/.claude/handoff.md"');
  });

  it("shows not safe with the reason as title when there is one", () => {
    const html = badge({ kind: "unsafe", detail: "tests running" });
    expect(html).toContain('data-close-badge="unsafe"');
    expect(html).toContain("Not safe");
    expect(html).toContain("text-amber-400");
    expect(html).toContain('title="tests running"');
    expect(badge({ kind: "unsafe", detail: "" })).not.toContain("title=");
  });
});

describe("TidyButton", () => {
  it("labels the ready count", () => {
    const html = renderToStaticMarkup(
      createElement(TidyButton, { ready: 2, onClick: vi.fn() }),
    );
    expect(html).toContain('aria-label="Tidy sessions: 2 ready to close"');
    expect(html).toContain('data-tidy-ready="2"');
    expect(html).toContain("data-tidy-button");
    expect(html).toMatch(/>2<\/span>/);
  });

  it("shows no count at 0", () => {
    const html = renderToStaticMarkup(
      createElement(TidyButton, { ready: 0, onClick: vi.fn() }),
    );
    expect(html).toContain('aria-label="Tidy sessions: 0 ready to close"');
    expect(html).not.toMatch(/>0<\/span>/);
  });
});

function row(over: Partial<TidyRow> & Pick<TidyRow, "id">): TidyRow {
  return {
    title: `Session ${over.id}`,
    cwd: "/p/monocode",
    projectName: "monocode",
    updatedAt: NOW - 2 * HOUR,
    close: null,
    checked: true,
    open: false,
    ...over,
  };
}

function panel(rows: TidyRow[]) {
  return renderToStaticMarkup(
    createElement(TidyPanelContent, {
      rows,
      now: NOW,
      onArchive: vi.fn(),
      onUndo: vi.fn(async () => []),
      onOpen: vi.fn(),
      onClose: vi.fn(),
    }),
  );
}

/** The markup of one row, from its opening tag to the next row or group. */
function rowHtml(html: string, id: string): string {
  const start = html.indexOf(`data-tidy-row="${id}"`);
  expect(start).toBeGreaterThanOrEqual(0);
  const end = html.indexOf("data-tidy-row=", start + 1);
  return html.slice(start, end < 0 ? undefined : end);
}

function ticked(html: string, id: string): boolean {
  return /<input type="checkbox"[^>]*checked=""/.test(rowHtml(html, id));
}

function selectedTab(html: string): string | undefined {
  return /aria-selected="true" data-tidy-filter="([a-z]+)"/.exec(html)?.[1];
}

it("keeps Archive and Undo outside the scrolling list in a viewport-sized dialog", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const rows = Array.from({ length: 60 }, (_, index) =>
    row({ id: String(index), close: { kind: "safe", detail: "" } }),
  );
  try {
    act(() => root.render(createElement(TidyPanel, {
      rows,
      now: NOW,
      onArchive: async () => ({ archived: ["0"], kept: 59 }),
      onUndo: async () => [],
      onOpen: vi.fn(),
      onClose: vi.fn(),
    })));
    const dialog = document.querySelector('[role="dialog"]')!;
    const list = dialog.querySelector("[data-tidy-row]")!.closest(".overflow-y-auto")!;
    const archive = dialog.querySelector<HTMLButtonElement>("[data-tidy-archive]")!;
    expect(list.querySelectorAll("[data-tidy-row]")).toHaveLength(60);
    expect(list.contains(archive)).toBe(false);
    expect(dialog.className).toContain("100dvh");
    await act(async () => archive.click());
    expect(dialog.querySelector("[data-tidy-undo]")).not.toBeNull();
    expect(list.querySelector("[data-tidy-undo]")).toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("shows why the last Archive kept a row, under that row", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const rows = [
    row({ id: "a", close: { kind: "safe", detail: "" } }),
    row({ id: "b", close: { kind: "safe", detail: "" } }),
  ];
  try {
    act(() => root.render(createElement(TidyPanel, {
      rows,
      now: NOW,
      onArchive: async () => ({
        archived: ["a"],
        kept: 1,
        reasons: { b: "Merge back did not run: unfinished rebase." },
      }),
      onUndo: async () => [],
      onOpen: vi.fn(),
      onClose: vi.fn(),
    })));
    const dialog = document.querySelector('[role="dialog"]')!;
    await act(async () =>
      dialog.querySelector<HTMLButtonElement>("[data-tidy-archive]")!.click(),
    );
    const kept = dialog.querySelector('[data-tidy-row="b"] [data-tidy-kept]');
    expect(kept?.textContent).toBe("Kept: Merge back did not run: unfinished rebase.");
    expect(dialog.querySelector('[role="status"]')?.textContent).toContain(
      "Kept 1, reason shown under each.",
    );
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

it("keeps the reason for a kept row that dropped off the list", async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const root = createRoot(document.createElement("div"));
  const safe = { kind: "safe" as const, detail: "" };
  const props = {
    now: NOW,
    onArchive: async () => ({
      archived: [],
      kept: 1,
      reasons: { b: "It changed." },
    }),
    onUndo: async () => [],
    onOpen: vi.fn(),
    onClose: vi.fn(),
  };
  try {
    act(() => root.render(createElement(TidyPanel, {
      ...props,
      rows: [row({ id: "a", close: safe }), row({ id: "b", close: safe })],
    })));
    const dialog = () => document.querySelector('[role="dialog"]')!;
    await act(async () =>
      dialog().querySelector<HTMLButtonElement>("[data-tidy-archive]")!.click(),
    );
    act(() => root.render(createElement(TidyPanel, {
      ...props,
      rows: [row({ id: "a", close: safe })],
    })));
    expect(dialog().querySelector("[data-tidy-kept-off-list]")?.textContent).toBe(
      "Kept Session b: It changed.",
    );
    // Switching tabs keeps the reasons.
    await act(async () =>
      dialog().querySelector<HTMLButtonElement>('[data-tidy-filter="all"]')!.click(),
    );
    expect(dialog().querySelector("[data-tidy-kept-off-list]")).not.toBeNull();
  } finally {
    act(() => root.unmount());
    vi.unstubAllGlobals();
  }
});

describe("TidyPanelContent", () => {
  it("opens on the first tab with something in it", () => {
    const html = panel([
      row({
        id: "h",
        close: { kind: "handover", detail: "/p/monocode/.claude/handoff.md" },
      }),
      row({ id: "u", close: { kind: "unsafe", detail: "deploy running" } }),
    ]);
    expect(html).toContain("data-tidy-panel");
    expect(selectedTab(html)).toBe("handover");
    expect(html).toMatch(/data-tidy-filter="safe"[^>]*>.*?>0<\/span>/);
    expect(html).toMatch(/data-tidy-filter="handover"[^>]*>.*?>1<\/span>/);
    expect(html).toMatch(/data-tidy-filter="all"[^>]*>.*?>2<\/span>/);
    expect(html).toContain("stay in the Archived filter");
  });

  it("falls back to Everything when only unsafe or fresh rows exist", () => {
    const html = panel([
      row({ id: "u", close: { kind: "unsafe", detail: "" } }),
    ]);
    expect(selectedTab(html)).toBe("all");
    expect(ticked(html, "u")).toBe(false);
  });

  it("ticks safe and handover rows, not open or unread ones", () => {
    const html = panel([
      row({ id: "s1", close: { kind: "safe", detail: "" } }),
      row({
        id: "s2",
        close: { kind: "safe", detail: "" },
        open: true,
      }),
      row({
        id: "s3",
        close: { kind: "safe", detail: "" },
        checked: false,
      }),
      row({
        id: "s4",
        cwd: "/p/yap",
        projectName: "yap",
        close: { kind: "safe", detail: "" },
        updatedAt: NOW - 3 * 24 * HOUR,
      }),
    ]);
    expect(selectedTab(html)).toBe("safe");
    expect(ticked(html, "s1")).toBe(true);
    expect(ticked(html, "s2")).toBe(false);
    expect(ticked(html, "s3")).toBe(false);
    expect(ticked(html, "s4")).toBe(true);
    expect(rowHtml(html, "s1")).toContain(">2h<");
    expect(rowHtml(html, "s4")).toContain(">3d<");
    expect(html.indexOf(">monocode<")).toBeLessThan(html.indexOf(">yap<"));
    expect(html).toMatch(/data-tidy-archive=""[^>]*>Archive 2<\/button>/);
  });

  it("ticks handover rows and shows the short path", () => {
    const html = panel([
      row({
        id: "h",
        close: { kind: "handover", detail: "/p/monocode/.claude/handoff.md" },
      }),
    ]);
    expect(ticked(html, "h")).toBe(true);
    expect(rowHtml(html, "h")).toContain('data-close-badge="handover"');
    expect(rowHtml(html, "h")).toContain(">.claude/handoff.md<");
    expect(html).toMatch(/data-tidy-archive=""[^>]*>Archive 1<\/button>/);
  });

  it("moves the not-safe row out of the idle tab", () => {
    const old = NOW - 10 * 24 * HOUR;
    const html = panel([
      row({ id: "u", close: { kind: "unsafe", detail: "x" }, updatedAt: old }),
      row({ id: "n", updatedAt: old }),
    ]);
    expect(selectedTab(html)).toBe("idle");
    expect(html).not.toContain('data-tidy-row="u"');
    expect(ticked(html, "n")).toBe(true);
    expect(html).toMatch(/data-tidy-archive=""[^>]*>Archive 1<\/button>/);
  });

  it("shows the age, reason and Open for each unticked Stale row", () => {
    const html = panel(["a", "b", "c"].map((id) => row({
      id, updatedAt: NOW - 8 * 24 * HOUR,
      close: { kind: "unsafe", detail: "waiting for " + id },
    })));
    expect(selectedTab(html)).toBe("stale");
    for (const id of ["a", "b", "c"]) {
      expect(ticked(html, id)).toBe(false);
      expect(rowHtml(html, id)).toContain(">8d<");
      expect(rowHtml(html, id)).toContain(">waiting for " + id + "<");
      expect(rowHtml(html, id)).toContain(">Open<");
    }
  });

  it("disables Archive at 0", () => {
    const html = panel([]);
    expect(html).toContain("Nothing here.");
    expect(html).toMatch(
      /disabled=""[^>]*data-tidy-archive|data-tidy-archive=""[^>]*disabled=""/,
    );
    expect(html).toContain(">Archive 0<");
    expect(html).not.toContain("data-tidy-undo");
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { CostReport, CostRow } from "../data/costReport";
import { CostChip } from "./CostChip";

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }));
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

const opus: CostRow = {
  date: "2026-12-22",
  model: "claude-opus-5-5",
  family: "opus",
  account: "claude:main",
  project: "/Users/me/app",
  harness: "claude",
  usd: 2.5,
  savedUsd: 1,
  inputTokens: 200,
  outputTokens: 100,
  cacheReadTokens: 700,
  cacheWriteTokens: 0,
  calls: 2,
};
const report: CostReport = {
  rows: [
    opus,
    {
      ...opus,
      model: "gpt-6.3-astra",
      harness: "codex",
      family: "gpt",
      account: "codex:codex-plus",
      usd: null,
      savedUsd: 0,
    },
    {
      ...opus,
      date: "2026-12-16",
      account: "claude:cx",
      model: "claude-sonnet-5",
      family: "sonnet",
      usd: 6,
    },
    { ...opus, date: "2026-12-15", usd: 100 },
  ],
  accounts: [
    { key: "claude:main", label: "main", harness: "claude", dir: "~/.claude" },
    { key: "claude:cx", label: "cx", harness: "claude", dir: "~/.claude-exec" },
    {
      key: "codex:codex-plus",
      label: "codex-plus",
      harness: "codex",
      dir: "~/.codex-plus",
    },
  ],
  scan: { ms: 37, filesTotal: 25, filesRead: 3, bytesRead: 800, cached: true },
  unpriced: ["claude-unknown"],
  unreadable: 2,
};

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.setSystemTime(new Date(2026, 11, 22, 12));
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("opens cached costs during refresh and switches the headline and tables independently of the chart", async () => {
  invoke.mockResolvedValueOnce(report);
  act(() => root.render(createElement(CostChip, { variant: "inset" })));
  const chip = container.querySelector<HTMLElement>("[data-cost-chip]")!;
  expect(chip.textContent).toBe("Cost");
  await act(async () => {
    await vi.advanceTimersByTimeAsync(4_000);
  });
  expect(chip.textContent).toBe("$2.50 today");

  vi.advanceTimersByTime(61_000);
  let finish!: (value: CostReport) => void;
  invoke.mockReturnValueOnce(
    new Promise<CostReport>((resolve) => {
      finish = resolve;
    }),
  );
  act(() => chip.click());
  const panel = document.querySelector<HTMLElement>(
    '[role="dialog"] [data-cost-panel]',
  )!;
  expect(invoke).toHaveBeenCalledTimes(2);
  expect(panel.querySelector("h2")?.textContent).toBe("$2.50");
  expect(panel.textContent).toContain("at API prices, estimate");
  expect(panel.textContent).toContain("1K plan tokens");
  expect(panel.querySelectorAll('[role="img"]')).toHaveLength(14);
  const model = panel.querySelector('[data-cost-model="claude-opus-5-5"]')!;
  expect(Array.from(model.children, (cell) => cell.textContent)).toEqual([
    "Opus 5.5",
    "200",
    "100",
    "700",
    "$1.00",
    "$2.50",
  ]);
  expect(
    panel.querySelector('[data-cost-model="gpt-6.3-astra"]')?.textContent,
  ).toContain("plan");
  expect(
    panel.querySelector('[data-cost-account="codex:codex-plus"]')?.textContent,
  ).toContain("plan");
  expect(panel.querySelector('[data-cost-account="claude:cx"]')).toBeNull();
  expect(panel.querySelector('[data-cost-model="claude-sonnet-5"]')).toBeNull();
  expect(panel.textContent).toContain("claude-unknown");
  expect(panel.textContent).toContain(
    "Not counted: Cursor (it reports no token counts)",
  );
  expect(panel.textContent).toContain("Could not read 2");
  expect(
    panel.querySelector('[data-cost-scan-ms="37"][data-cost-files-read="3"]')
      ?.textContent,
  ).toBe("Scanned 25 files in 37 ms, re-read 3");
  const rescan = panel.querySelector<HTMLButtonElement>("[data-cost-rescan]")!;
  expect(rescan.disabled).toBe(true);

  const week = panel.querySelector<HTMLButtonElement>(
    '[data-cost-period="week"]',
  )!;
  act(() => week.click());
  expect(week.getAttribute("aria-pressed")).toBe("true");
  expect(panel.querySelector("h2")?.textContent).toBe("$8.50");
  expect(
    panel.querySelector('[data-cost-account="claude:cx"]')?.textContent,
  ).toContain("$6.00");
  expect(
    panel.querySelector('[data-cost-model="claude-sonnet-5"]')?.textContent,
  ).toContain("Sonnet 5");
  expect(panel.querySelectorAll('[role="img"]')).toHaveLength(14);
  await act(async () => finish({ ...report, unreadable: 0 }));
  expect(panel.textContent).not.toContain("Could not read");
  expect(week.getAttribute("aria-pressed")).toBe("true");
  act(() =>
    panel.querySelector<HTMLButtonElement>('[data-cost-period="day"]')!.click(),
  );
  expect(panel.querySelector("h2")?.textContent).toBe("$2.50");
  expect(panel.querySelector('[data-cost-account="claude:cx"]')).toBeNull();
  expect(invoke).toHaveBeenCalledTimes(2);

  expect(rescan.disabled).toBe(false);
  invoke.mockResolvedValueOnce({
    ...report,
    rows: [{ ...opus, usd: 3 }],
    scan: { ...report.scan, filesRead: 1 },
  });
  await act(async () => rescan.click());
  expect(
    panel.querySelector('[data-cost-files-read="1"][data-cost-scan-ok="true"]'),
  ).not.toBeNull();
  expect(panel.querySelector("h2")?.textContent).toBe("$3.00");
  expect(chip.textContent).toBe("$3.00 today");

  act(() =>
    window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" })),
  );
  expect(document.querySelector("[data-cost-panel]")).toBeNull();
  act(() =>
    chip.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
    ),
  );
  expect(document.querySelector("[data-cost-panel]")).not.toBeNull();
  expect(invoke).toHaveBeenCalledTimes(3);
});

it("lists projects under the app's own names and folds a long list", async () => {
  localStorage.setItem(
    "monocode.recentProjects",
    JSON.stringify([{ path: "/Users/me/app", openedAt: 1 }]),
  );
  const at = (project: string | null, usd: number) => ({
    ...opus,
    project,
    usd,
  });
  invoke.mockResolvedValue({
    ...report,
    rows: [
      at("/Users/me/app/ios", 20),
      at("/Users/me/app", 10),
      at(null, 99),
      ...[7, 6, 5, 4, 3, 2].map((usd) => at(`/Users/me/p${usd}`, usd)),
    ],
  });
  act(() => root.render(createElement(CostChip, { variant: "inset" })));
  // The store outlives a test, so step past its last report.
  vi.advanceTimersByTime(10 * 60_000);
  await act(async () =>
    container.querySelector<HTMLElement>("[data-cost-chip]")!.click(),
  );
  const panel = document.querySelector<HTMLElement>("[data-cost-panel]")!;
  const names = () =>
    Array.from(
      panel.querySelectorAll("[data-cost-project] dt"),
      (name) => name.textContent,
    );
  expect(names()).toEqual(["app", "p7", "p6", "p5", "p4", "p3"]);
  expect(
    panel.querySelector('[data-cost-project="/Users/me/app"]')?.textContent,
  ).toBe("app$30.00");
  const more = panel.querySelector<HTMLButtonElement>(
    "[data-cost-projects-more]",
  )!;
  expect(more.textContent).toBe("Show 2 more");
  act(() => more.click());
  expect(names()).toEqual([
    "app",
    "p7",
    "p6",
    "p5",
    "p4",
    "p3",
    "p2",
    "Other folders",
  ]);
  expect(more.textContent).toBe("Show less");
});

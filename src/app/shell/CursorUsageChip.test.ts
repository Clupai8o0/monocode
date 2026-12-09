// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.hoisted(() => vi.fn());
vi.mock("@tauri-apps/api/core", () => ({ invoke }));

import { clearCursorUsageCache } from "../../features/providers/model/cursorUsage";
import { saveShowRemainingUsage } from "../../features/settings/model/displayPrefs";
import { UsageFooter } from "./UsageFooter";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  saveShowRemainingUsage(false);
  invoke.mockReset();
  clearCursorUsageCache();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  clearCursorUsageCache();
  vi.unstubAllGlobals();
});

describe("CursorUsageChip in UsageFooter", () => {
  it("renders All chip first and Cursor chip with Auto and API pools", async () => {
    const resetsAt = Date.now() + 2 * 60 * 60_000 + 15 * 60_000;
    invoke.mockResolvedValueOnce({
      status: "ok",
      body: JSON.stringify({
        billingCycleEnd: String(resetsAt),
        planUsage: { autoPercentUsed: 22.6, apiPercentUsed: 4 },
        displayMessage: "You've used 23% of your included usage",
      }),
    });

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: { id: "cursor-1", harness: "cursor" },
        }),
      );
    });
    await vi.waitFor(() => {
      expect(container.querySelector('[data-pool="Auto"]')).not.toBeNull();
    });

    expect(invoke).toHaveBeenCalledExactlyOnceWith("cursor_usage");
    const allChip = container.querySelector("[data-all-usage]");
    const cursorChip = container.querySelector<HTMLElement>("[data-cursor-usage]");
    expect(allChip).not.toBeNull();
    expect(cursorChip).not.toBeNull();
    expect(
      Boolean(
        allChip &&
          cursorChip &&
          allChip.compareDocumentPosition(cursorChip) &
            Node.DOCUMENT_POSITION_FOLLOWING,
      ),
    ).toBe(true);

    expect(cursorChip?.getAttribute("title")).toBe(
      "You've used 23% of your included usage",
    );
    const autoPool = cursorChip?.querySelector('[data-pool="Auto"]');
    const apiPool = cursorChip?.querySelector('[data-pool="API"]');
    expect(autoPool?.textContent).toContain("Auto");
    expect(autoPool?.textContent).toContain("23% used");
    expect(autoPool?.textContent).toContain("2h");
    expect(apiPool?.textContent).toContain("API");
    expect(apiPool?.textContent).toContain("4% used");
  });

  it("uses the smoke seed without calling invoke and respects remaining preference", async () => {
    saveShowRemainingUsage(true);
    localStorage.setItem(
      "monocode.smoke.cursorUsage",
      JSON.stringify({
        planUsage: { autoPercentUsed: 30, apiPercentUsed: 10 },
        displayMessage: "Seeded Cursor usage",
      }),
    );

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: { id: "cursor-2", harness: "cursor" },
        }),
      );
    });

    expect(invoke).not.toHaveBeenCalled();
    const autoPool = container.querySelector('[data-pool="Auto"]');
    const apiPool = container.querySelector('[data-pool="API"]');
    expect(autoPool?.textContent).toContain("70% left");
    expect(apiPool?.textContent).toContain("90% left");
  });

  it("shows the status message when Cursor usage is unavailable", async () => {
    invoke.mockResolvedValueOnce({
      status: "unavailable",
      message: "Cursor is not signed in",
    });

    await act(async () => {
      root.render(
        createElement(UsageFooter, {
          providers: [],
          session: { id: "cursor-3", harness: "cursor" },
        }),
      );
    });
    await vi.waitFor(() => {
      expect(container.textContent).toContain("Cursor is not signed in");
    });

    const cursorChip = container.querySelector<HTMLElement>("[data-cursor-usage]");
    expect(cursorChip?.textContent).toContain("Cursor is not signed in");
    expect(cursorChip?.getAttribute("title")).toBe("Cursor is not signed in");
  });
});

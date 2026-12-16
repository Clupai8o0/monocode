// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({ invoke: (...args: unknown[]) => invoke(...args) }));

import {
  MOVE_IN_KEY,
  previewMoveIn,
  runMoveIn,
  shouldOfferMoveIn,
  type MoveInReport,
} from "./moveIn";

const status = {
  sourceFound: true,
  oldAppRunning: false,
  targetHasData: false,
  source: "/old",
};

function report(dryRun: boolean): MoveInReport {
  return {
    counts: { sessions: { found: 4, imported: dryRun ? 4 : 4, existing: 0 } },
    skipped: [{ item: "in_flight_sessions", reason: "running sessions import as interrupted" }],
    parked: [],
    oldAppRunning: false,
    dryRun,
  };
}

const OLD: [string, string][] = [
  ["monocode.recentProjects", JSON.stringify([{ path: "/p/a", openedAt: 2 }])],
  ["monocode.projectRailOrder", JSON.stringify(["/p/a"])],
  ["monocode.uiScale", "1.1"],
  ["monocode.fork.games.best", "{}"],
];

describe("move in", () => {
  beforeEach(() => {
    localStorage.clear();
    invoke.mockReset();
    invoke.mockImplementation(async (command: string) => {
      if (command === "move_in_read_local_storage") return OLD;
      if (command === "move_in_preview") return report(true);
      if (command === "move_in_import") return report(false);
      throw new Error(command);
    });
  });

  it("offers only on an empty new build with old data, once", () => {
    expect(shouldOfferMoveIn(status, localStorage)).toBe(true);
    expect(shouldOfferMoveIn({ ...status, sourceFound: false }, localStorage)).toBe(false);
    expect(shouldOfferMoveIn({ ...status, targetHasData: true }, localStorage)).toBe(false);
    localStorage.setItem("monocode.recentProjects", "[]");
    expect(shouldOfferMoveIn(status, localStorage)).toBe(true);
    localStorage.clear();
    localStorage.setItem(MOVE_IN_KEY, "{}");
    expect(shouldOfferMoveIn(status, localStorage)).toBe(false);
  });

  it("preview writes nothing", async () => {
    const summary = await previewMoveIn(localStorage);
    expect(localStorage.length).toBe(0);
    expect(summary.dryRun).toBe(true);
    expect(summary.rows.find((row) => row.kind === "sessions")?.found).toBe(4);
  });

  it("import writes settings, parks old-only keys and marks done", async () => {
    const summary = await runMoveIn(localStorage);
    expect(localStorage.getItem("monocode.uiScale")).toBe("1.1");
    expect(JSON.parse(localStorage.getItem("monocode.projectRailOrder")!)).toEqual(["/p/a"]);
    expect(localStorage.getItem("monocode.fork.games.best")).toBeNull();
    expect(localStorage.getItem(MOVE_IN_KEY)).toContain("imported");
    const call = invoke.mock.calls.find(([command]) => command === "move_in_import");
    expect(call?.[1]).toEqual({ parkedLocalStorage: { "monocode.fork.games.best": "{}" } });
    expect(summary.parked.some((note) => note.item.startsWith("Games"))).toBe(true);
    expect(summary.rows.find((row) => row.kind === "projects")?.imported).toBe(1);
  });

  it("a second import adds nothing", async () => {
    await runMoveIn(localStorage);
    const before = JSON.stringify(Object.entries(localStorage));
    const summary = await runMoveIn(localStorage);
    const projects = summary.rows.find((row) => row.kind === "projects");
    expect(projects?.imported).toBe(0);
    expect(projects?.existing).toBe(1);
    expect(localStorage.getItem("monocode.projectRailOrder")).toBe(JSON.stringify(["/p/a"]));
    expect(before.length).toBeGreaterThan(0);
  });

  it("counts what is new per entry, not per key", async () => {
    localStorage.setItem(
      "monocode.recentProjects",
      JSON.stringify([{ path: "/p/a", openedAt: 9 }]),
    );
    localStorage.setItem("monocode.uiScale", "2");
    invoke.mockImplementation(async (command: string) => {
      if (command === "move_in_read_local_storage") {
        return [
          [
            "monocode.recentProjects",
            JSON.stringify([
              { path: "/p/a", openedAt: 2 },
              { path: "/p/b", openedAt: 1 },
              { path: "/p/c", openedAt: 1 },
            ]),
          ],
          ["monocode.projectRailOrder", JSON.stringify(["/p/a", "/p/b"])],
          ["monocode.uiScale", "1.1"],
          ["monocode.themeHue", "200"],
        ];
      }
      if (command === "move_in_preview") return report(true);
      throw new Error(command);
    });
    const summary = await previewMoveIn(localStorage);
    const row = (kind: string) => summary.rows.find((r) => r.kind === kind);
    expect(row("projects")).toMatchObject({ found: 3, imported: 2, existing: 1 });
    expect(row("railOrder")).toMatchObject({ found: 2, imported: 2, existing: 0 });
    expect(row("settings")).toMatchObject({ found: 2, imported: 1, existing: 1 });
  });
});

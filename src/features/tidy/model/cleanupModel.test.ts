import { describe, expect, it } from "vitest";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import {
  cleanupAge,
  cleanupAction,
  cleanupCandidates,
  cleanupResult,
  diskRows,
  firstFilledFilter,
  groupByProject,
  handoverLocation,
  IDLE_AFTER_MS,
  inCleanupFilter,
  isHeld,
  readyToClose,
  tickedByDefault,
} from "./cleanupModel";

function row(id: string, extra: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    cwd: "/p/a",
    harness: "claude",
    model: "m",
    runtimeMode: "default",
    title: id,
    createdAt: 1,
    updatedAt: 1,
    ...extra,
  } as SessionSummary;
}

const nothingHeld = { busy: new Set<string>(), approval: new Set<string>() };

describe("cleanupCandidates", () => {
  it("protects idle leads until their orchestration is finished or stopped", () => {
    const rows = (["active", "paused", "finished", "stopped"] as const).map((status) =>
      row(status, { orchestration: { status, tasks: [] } }),
    );
    expect(cleanupCandidates(rows, nothingHeld).map((r) => r.id)).toEqual(["finished", "stopped"]);
  });

  it("leaves out what must not be tidied away unseen", () => {
    const rows = [
      row("plain"),
      row("archived", { archived: true }),
      row("pinned", { pinned: true }),
      row("draft", { draft: true }),
      row("hidden", { sidebarHidden: true }),
      row("worker", { orchestrationLeadId: "lead" }),
    ];
    expect(cleanupCandidates(rows, nothingHeld).map((r) => r.id)).toEqual([
      "plain",
    ]);
  });

  it("leaves out sessions working, waiting or on screen", () => {
    const rows = [row("a"), row("busy"), row("asking"), row("shown")];
    const held = {
      activeSessionId: "shown",
      busy: new Set(["busy"]),
      approval: new Set(["asking"]),
    };
    expect(cleanupCandidates(rows, held).map((r) => r.id)).toEqual(["a"]);
    expect(isHeld("busy", held)).toBe(true);
    expect(isHeld("a", held)).toBe(false);
  });
});

describe("inCleanupFilter", () => {
  const now = 10 * IDLE_AFTER_MS;

  it("matches the close line for Safe and Handover", () => {
    expect(inCleanupFilter(now, "safe", "safe", now)).toBe(true);
    expect(inCleanupFilter(now, "handover", "safe", now)).toBe(false);
    expect(inCleanupFilter(now, undefined, "safe", now)).toBe(false);
    expect(inCleanupFilter(now, "handover", "handover", now)).toBe(true);
  });

  it("matches by age for Idle, with the edge counted in", () => {
    expect(inCleanupFilter(now - IDLE_AFTER_MS, undefined, "idle", now)).toBe(
      true,
    );
    expect(
      inCleanupFilter(now - IDLE_AFTER_MS + 1, undefined, "idle", now),
    ).toBe(false);
  });

  it("shows every row under Everything", () => {
    expect(inCleanupFilter(now, "unsafe", "all", now)).toBe(true);
  });

  it("separates unsafe chats from Idle at exactly seven days and never ticks Stale", () => {
    const old = now - IDLE_AFTER_MS;
    expect(inCleanupFilter(old, "unsafe", "stale", now)).toBe(true);
    expect(inCleanupFilter(old, "unsafe", "idle", now)).toBe(false);
    expect(inCleanupFilter(old + 1, "unsafe", "stale", now)).toBe(false);
    expect(inCleanupFilter(old, "safe", "stale", now)).toBe(false);
    expect(tickedByDefault("unsafe", "stale", false, true)).toBe(false);
  });
});

describe("folder rows", () => {
  const clean = { path: "/small", bytes: 400_000_000, removable: true, reason: null };
  const large = { ...clean, path: "/large", bytes: 9_000_000_000 };
  const kept = { ...large, removable: false, reason: "locked" };
  const archived = (id: string, path: string) =>
    row(id, { archived: true, worktreeCwd: path });

  it("shows only archived folders still present, once each, largest first", () => {
    const rows = [
      archived("a", "/small"), archived("b", "/large"), archived("c", "/small/"),
      archived("d", "/missing"), row("e", { worktreeCwd: "/open" }),
      { ...archived("f", "/gone"), worktreeRemoved: true }, row("g", { archived: true }),
    ];
    const folders = new Map([
      ["a", clean], ["b", kept], ["c", clean], ["d", { ...clean, bytes: null }],
      ["e", { ...clean, path: "/open" }], ["f", { ...clean, path: "/gone" }],
    ]);
    expect(diskRows(rows, folders).map((r) => r.id)).toEqual(["b", "a"]);
    expect(tickedByDefault(undefined, "disk", false, true, clean.removable)).toBe(true);
    expect(tickedByDefault(undefined, "disk", false, true, kept.removable)).toBe(false);
    expect(tickedByDefault(undefined, "disk", false, true)).toBe(false);
  });

  it("counts selected chats but sums only known removable folders, once each", () => {
    const selection = [clean, clean, large, { ...kept, path: "/locked" },
      ...Array(8).fill(undefined)];
    expect(cleanupAction("safe", selection)).toBe("Archive 12 · frees 9.4 GB");
    expect(cleanupAction("safe", [kept, undefined])).toBe("Archive 2");
    expect(cleanupAction("disk", [clean])).toBe("Remove 1 · frees 400 MB");
  });

  it("builds the model for 200 sessions in under 2 ms", () => {
    const rows = Array.from({ length: 200 }, (_, i) =>
      row(String(i), { archived: i % 2 === 0, worktreeCwd: "/tree/" + i }));
    const folders = new Map(rows.map((r, i) => [r.id, {
      ...clean, path: r.worktreeCwd!, bytes: (i * 73) % 200,
    }]));
    const samples = Array.from({ length: 31 }, () => {
      const start = performance.now();
      const active = cleanupCandidates(rows, nothingHeld);
      const disk = diskRows(rows, folders);
      const label = cleanupAction("disk", disk.map((r) => folders.get(r.id)));
      const elapsed = performance.now() - start;
      expect(active.length).toBe(100);
      expect(label).toContain("Remove 100");
      return elapsed;
    });
    expect(samples.sort((a, b) => a - b)[15]).toBeLessThan(2);
  });
});

describe("tickedByDefault", () => {
  it("ticks closed, finished sessions", () => {
    expect(tickedByDefault("safe", "safe", false, true)).toBe(true);
    expect(tickedByDefault(undefined, "idle", false, true)).toBe(true);
  });

  it("never starts ticked for open, unsafe or Everything", () => {
    expect(tickedByDefault("safe", "safe", true, true)).toBe(false);
    expect(tickedByDefault("unsafe", "idle", false, true)).toBe(false);
    expect(tickedByDefault("safe", "all", false, true)).toBe(false);
  });

  it("waits for a session's last reply to be read", () => {
    expect(tickedByDefault(undefined, "idle", false, false)).toBe(false);
  });
});

describe("groupByProject", () => {
  it("keeps rows together in first-seen order", () => {
    const groups = groupByProject([
      { cwd: "/b", id: 1 },
      { cwd: "/a", id: 2 },
      { cwd: "/b", id: 3 },
    ]);
    expect(groups.map((g) => g.cwd)).toEqual(["/b", "/a"]);
    expect(groups[0].rows.map((r) => r.id)).toEqual([1, 3]);
  });
});

describe("labels", () => {
  it("shortens ages", () => {
    expect(cleanupAge(-5)).toBe("0m");
    expect(cleanupAge(12 * 60_000)).toBe("12m");
    expect(cleanupAge(5 * 3_600_000)).toBe("5h");
    expect(cleanupAge(3 * 86_400_000)).toBe("3d");
  });

  it("mentions kept sessions only when there are some", () => {
    expect(cleanupResult(3, 0)).toBe("Archived 3.");
    expect(cleanupResult(3, 1)).toBe("Archived 3. Kept 1, reason shown under each.");
  });
});

describe("firstFilledFilter", () => {
  it("prefers the earliest tab with rows", () => {
    expect(firstFilledFilter(() => 2)).toBe("safe");
    expect(
      firstFilledFilter((f) => (f === "handover" || f === "all" ? 1 : 0)),
    ).toBe("handover");
    expect(firstFilledFilter((f) => (f === "all" ? 3 : 0))).toBe("all");
  });
  it("falls back to Safe when there is nothing at all", () => {
    expect(firstFilledFilter(() => 0)).toBe("safe");
  });
});

describe("readyToClose", () => {
  it("counts safe and handover only", () => {
    expect(
      readyToClose(["safe", "handover", "unsafe", undefined, "safe"]),
    ).toBe(3);
    expect(readyToClose([])).toBe(0);
  });
});

describe("handoverLocation", () => {
  it("shortens a path inside the project", () => {
    expect(handoverLocation("/p/a/.claude/handoff.md", "/p/a")).toBe(
      ".claude/handoff.md",
    );
    expect(handoverLocation("/p/a/x.md", "/p/a/")).toBe("x.md");
  });
  it("leaves anything else whole", () => {
    expect(handoverLocation("/p/ab/x.md", "/p/a")).toBe("/p/ab/x.md");
    expect(handoverLocation(".claude/handoff.md", "/p/a")).toBe(
      ".claude/handoff.md",
    );
  });
});

import { describe, expect, it, vi } from "vitest";
import type { SessionSummary } from "../../sessions/data/sessionStore";
import type { Session } from "../../sessions/model/session";
import { folderMergedByPr, readSettleChat } from "./prSettleRead";

function row(more: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id: "chat",
    title: "Fix the card",
    cwd: "/repo",
    updatedAt: 5,
    ...more,
  } as SessionSummary;
}

function saved(more: Partial<Session> = {}): Session {
  return { id: "chat", cwd: "/repo", ...more } as Session;
}

function io(record: Session | null, rows: SessionSummary[]) {
  return {
    peek: vi.fn(async () => record),
    list: vi.fn(async () => rows),
  };
}

describe("readSettleChat", () => {
  it("gives the list row and the saved record of a plain chat", async () => {
    const record = saved();
    const deps = io(record, [row({ id: "other" }), row()]);
    expect(await readSettleChat("chat", deps)).toEqual({ row: row(), saved: record });
    expect(deps.list).toHaveBeenCalledWith("/repo");
  });

  it("gives null for a chat that is gone or not in its project's list", async () => {
    expect(await readSettleChat("chat", io(null, [row()]))).toBeNull();
    expect(await readSettleChat("chat", io(saved(), []))).toBeNull();
  });

  it("gives null for a chat Tidy would never offer", async () => {
    for (const more of [
      { draft: true },
      { sidebarHidden: true },
      { orchestrationLeadId: "lead" },
    ] as Partial<SessionSummary>[]) {
      expect(await readSettleChat("chat", io(saved(), [row(more)]))).toBeNull();
    }
  });

  it("still gives an archived or pinned row, so the caller can drop its event", async () => {
    const record = saved();
    expect(await readSettleChat("chat", io(record, [row({ archived: true })]))).toEqual({
      row: row({ archived: true }),
      saved: record,
    });
    expect(await readSettleChat("chat", io(record, [row({ pinned: true })]))).toEqual({
      row: row({ pinned: true }),
      saved: record,
    });
  });

  it("throws when the two reads disagree about the chat's folder", async () => {
    await expect(
      readSettleChat(
        "chat",
        io(saved({ worktreeCwd: "/wt/new" }), [row({ worktreeCwd: "/wt/old" })]),
      ),
    ).rejects.toThrow();
    await expect(
      readSettleChat(
        "chat",
        io(saved({ worktreeCwd: "/wt/a", worktreeRemoved: true }), [row({ worktreeCwd: "/wt/a" })]),
      ),
    ).rejects.toThrow();
  });

  it("lets a read failure through", async () => {
    const deps = { peek: vi.fn(async () => saved()), list: vi.fn().mockRejectedValue(new Error("busy")) };
    await expect(readSettleChat("chat", deps)).rejects.toThrow("busy");
  });
});

describe("folderMergedByPr", () => {
  const chat = {
    row: row({ worktreeCwd: "/wt/a" }),
    saved: saved({ worktreeCwd: "/wt/a", mergeTarget: "main" }),
  };

  it("asks git and the pull request about the chat's own folder", async () => {
    const check = vi.fn(async () => ({ removable: true, reason: null }));
    expect(await folderMergedByPr(chat, check)).toBe(true);
    expect(check).toHaveBeenCalledWith({ cwd: "/repo", path: "/wt/a", mergeTarget: "main" });
  });

  it("is false when the check refuses or fails", async () => {
    expect(
      await folderMergedByPr(chat, async () => ({ removable: false, reason: "unmerged work" })),
    ).toBe(false);
    expect(await folderMergedByPr(chat, vi.fn().mockRejectedValue(new Error("no git")))).toBe(false);
  });

  it("never asks without a merge target or a saved record", async () => {
    const check = vi.fn(async () => ({ removable: true, reason: null }));
    expect(
      await folderMergedByPr({ row: chat.row, saved: saved({ worktreeCwd: "/wt/a" }) }, check),
    ).toBe(false);
    expect(await folderMergedByPr({ row: chat.row, saved: null }, check)).toBe(false);
    expect(check).not.toHaveBeenCalled();
  });
});

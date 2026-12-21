import { describe, expect, it, vi } from "vitest";
import type { McpCaller } from "./mcpAccess";
import { runMcpLearnCall, type McpLearnDeps, type McpReceipts } from "./mcpLearn";
import { EMPTY_OPERATOR_POLICY, type OperatorPolicy } from "./operatorPolicy";

const caller = (over: Partial<McpCaller> = {}): McpCaller => ({
  id: "c1",
  name: "Grok Bot",
  level: "read",
  learn: "edit",
  projects: [],
  ...over,
});

const save = { pack: { slug: "demo", units: [] } };

function deps(over: Partial<McpLearnDeps> = {}, policy: Partial<OperatorPolicy> = {})
{
  const receipts: McpReceipts = new Map();
  const run = vi.fn(async (action: string) => ({ action }));
  const all: McpLearnDeps = {
    policy: async () => ({ ...EMPTY_OPERATOR_POLICY, ...policy }),
    canonical: async path => path,
    receipts,
    receiptLimit: 256,
    run,
    ...over,
  };
  return { all, receipts, run: all.run as typeof run };
}

describe("runMcpLearnCall", () => {
  it("runs a read for a client whose Learning is Read, and keeps no receipt", async () => {
    const { all, receipts, run } = deps();
    const result = await runMcpLearnCall(
      caller({ learn: "read" }),
      { action: "learn.status", input: {}, requestId: "r1" },
      all,
    );
    expect(result).toEqual({ action: "learn.status" });
    expect(run).toHaveBeenCalledWith("learn.status", {});
    expect(receipts.size).toBe(0);
  });

  it("refuses everything when Learning is Off, and a save when it is Read", async () => {
    const { all, run } = deps();
    await expect(
      runMcpLearnCall(caller({ learn: "off" }), { action: "learn.status", input: {}, requestId: "r1" }, all),
    ).rejects.toThrow("learn.status is not allowed for Grok Bot");
    await expect(
      runMcpLearnCall(
        caller({ learn: "read" }),
        { action: "learn.roadmap.save", input: save, requestId: "r2" },
        all,
      ),
    ).rejects.toThrow("learn.roadmap.save is not allowed for Grok Bot");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses an argument the tool does not declare", async () => {
    const { all, run } = deps();
    await expect(
      runMcpLearnCall(
        caller(),
        { action: "learn.pack.read", input: { pack: "demo", project: "/work/repo" }, requestId: "r1" },
        all,
      ),
    ).rejects.toThrow("Unknown argument project");
    expect(run).not.toHaveBeenCalled();
  });

  it("refuses a client that reaches a client project", async () => {
    const { all, run } = deps({}, { clientFolders: ["/clients"] });
    await expect(
      runMcpLearnCall(
        caller({ projects: ["/clients/acme"] }),
        { action: "learn.status", input: {}, requestId: "r1" },
        all,
      ),
    ).rejects.toThrow("acme is a client project, so this agent cannot use Learning.");
    expect(run).not.toHaveBeenCalled();
  });

  it("answers a retried save from its receipt instead of writing again", async () => {
    const { all, run } = deps();
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    const first = await runMcpLearnCall(caller(), request, all);
    const retry = await runMcpLearnCall(caller(), { ...request, receiptOnly: true }, all);
    expect(retry).toBe(first);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("refuses a request ID reused with different input", async () => {
    const { all } = deps();
    await runMcpLearnCall(caller(), { action: "learn.roadmap.save", input: save, requestId: "save-1" }, all);
    await expect(
      runMcpLearnCall(
        caller(),
        { action: "learn.roadmap.save", input: { pack: { slug: "other", units: [] } }, requestId: "save-1" },
        all,
      ),
    ).rejects.toThrow("Request ID was already used with different input");
  });

  it("keeps receipts apart for two clients using the same request ID", async () => {
    const { all, run } = deps();
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    await runMcpLearnCall(caller({ id: "c1" }), request, all);
    await runMcpLearnCall(caller({ id: "c2" }), request, all);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("will not write for a retry whose receipt is gone", async () => {
    const { all, run } = deps();
    await expect(
      runMcpLearnCall(
        caller(),
        { action: "learn.roadmap.save", input: save, requestId: "save-1", receiptOnly: true },
        all,
      ),
    ).rejects.toThrow("The request receipt is unavailable. Read the pack before retrying.");
    expect(run).not.toHaveBeenCalled();
  });

  it("forgets a failed save, so the same request ID can try again", async () => {
    const run = vi.fn<McpLearnDeps["run"]>()
      .mockRejectedValueOnce(new Error("Pick a Courses folder in Settings > Learn first."))
      .mockResolvedValueOnce({ slug: "demo" });
    const { all, receipts } = deps({ run });
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    await expect(runMcpLearnCall(caller(), request, all)).rejects.toThrow("Pick a Courses folder");
    await Promise.resolve();
    expect(receipts.size).toBe(0);
    await expect(runMcpLearnCall(caller(), request, all)).resolves.toEqual({ slug: "demo" });
  });

  it("refuses a save with a malformed request ID", async () => {
    const { all, run } = deps();
    await expect(
      runMcpLearnCall(caller(), { action: "learn.roadmap.save", input: save, requestId: "bad id" }, all),
    ).rejects.toThrow("Invalid request ID");
    expect(run).not.toHaveBeenCalled();
  });

  it("drops the oldest receipt past the limit", async () => {
    const { all, receipts } = deps({ receiptLimit: 2 });
    for (const id of ["a", "b", "c"]) {
      await runMcpLearnCall(caller(), { action: "learn.roadmap.save", input: save, requestId: id }, all);
    }
    expect([...receipts.keys()]).toEqual(["mcp-c1:b", "mcp-c1:c"]);
  });
});

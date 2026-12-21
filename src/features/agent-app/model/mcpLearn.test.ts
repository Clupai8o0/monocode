import { describe, expect, it, vi } from "vitest";
import type { McpCaller } from "./mcpAccess";
import { outsideLearnResult, runMcpLearnCall, type McpLearnDeps, type McpReceipts } from "./mcpLearn";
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

describe("outsideLearnResult", () => {
  const folder = "/Users/sam/Vault/sources/courses";

  it("gives status with no local path, machine name or file error text", () => {
    const status = {
      folder, hub: "Vivobook", notion: true, xp: 40, packs: [{ slug: "demo", steps: 3 }],
      problems: [
        { file: `${folder}/bad/pack.json`, message: "Unexpected token 'Be strict with' in JSON" },
        { file: folder, message: "EACCES: /Users/sam/Vault" },
      ],
    };
    const view = outsideLearnResult("learn.status", status);
    expect(view).toEqual({
      folder: "courses", hub: true, notion: true, xp: 40, packs: [{ slug: "demo", steps: 3 }],
      problems: [
        { file: "bad/pack.json", message: "This pack could not be read. Open Learn in MonoCode to see why." },
        { file: ".", message: "This pack could not be read. Open Learn in MonoCode to see why." },
      ],
    });
    expect(JSON.stringify(view)).not.toMatch(/Users|Vault|Vivobook|strict/);
    expect(outsideLearnResult("learn.status", { folder: null, hub: null, problems: [] }))
      .toEqual({ folder: null, hub: false, problems: [] });
  });

  it("gives a save result with paths inside the Courses folder only", () => {
    const saved = {
      slug: "demo", created: false, added: { steps: 1 },
      file: `${folder}/demo/pack.json`, backup: `${folder}/demo/.history/pack-20261221T110000Z.json`,
    };
    expect(outsideLearnResult("learn.roadmap.save", saved)).toEqual({
      slug: "demo", created: false, added: { steps: 1 },
      file: "demo/pack.json", backup: "demo/.history/pack-20261221T110000Z.json",
    });
    expect(outsideLearnResult("learn.roadmap.save", { ...saved, backup: null }))
      .toMatchObject({ backup: null });
  });

  it("leaves a pack read as it is", () => {
    const pack = { slug: "demo", units: [] };
    expect(outsideLearnResult("learn.pack.read", pack)).toBe(pack);
  });
});

describe("runMcpLearnCall", () => {
  it("runs a read for a client whose Learning is Read, and keeps no receipt", async () => {
    const { all, receipts, run } = deps();
    const result = await runMcpLearnCall(
      caller({ learn: "read" }),
      { action: "learn.status", input: {}, requestId: "r1" },
      all,
    );
    expect(result).toMatchObject({ action: "learn.status" });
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

  it("lets the same request try again after a failed save, as the host marks every retry", async () => {
    const run = vi.fn<McpLearnDeps["run"]>()
      .mockRejectedValueOnce(new Error("Pick a Courses folder in Settings > Learn first."))
      .mockResolvedValueOnce({ slug: "demo" });
    const { all, receipts } = deps({ run });
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    await expect(runMcpLearnCall(caller(), request, all)).rejects.toThrow("Pick a Courses folder");
    await Promise.resolve();
    expect(receipts.get("mcp-c1:save-1")?.failed).toBe(true);
    const retry = { ...request, receiptOnly: true };
    await expect(runMcpLearnCall(caller(), retry, all)).resolves.toMatchObject({ slug: "demo" });
    // The retry worked, so a third call gets its receipt and does not write again.
    await expect(runMcpLearnCall(caller(), retry, all)).resolves.toMatchObject({ slug: "demo" });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("refuses different input for a request ID whose save failed", async () => {
    const run = vi.fn<McpLearnDeps["run"]>().mockRejectedValueOnce(new Error("Too many steps."));
    const { all } = deps({ run });
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    await expect(runMcpLearnCall(caller(), request, all)).rejects.toThrow("Too many steps.");
    await Promise.resolve();
    const other = { ...request, input: { pack: { slug: "other", units: [] } }, receiptOnly: true };
    await expect(runMcpLearnCall(caller(), other, all))
      .rejects.toThrow("Request ID was already used with different input");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("lets a save refused before it ran try again once access is fixed", async () => {
    const { all, receipts, run } = deps();
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-1" };
    await expect(runMcpLearnCall(caller({ learn: "read" }), request, all)).rejects.toThrow("not allowed");
    expect(receipts.get("mcp-c1:save-1")?.failed).toBe(true);
    const retry = { ...request, receiptOnly: true };
    // Still refused while the setting is Read: the marker never skips the check.
    await expect(runMcpLearnCall(caller({ learn: "read" }), retry, all)).rejects.toThrow("not allowed");
    expect(run).not.toHaveBeenCalled();
    await expect(runMcpLearnCall(caller(), { ...retry, input: { pack: { slug: "other", units: [] } } }, all))
      .rejects.toThrow("different input");
    await expect(runMcpLearnCall(caller(), retry, all)).resolves.toMatchObject({ action: "learn.roadmap.save" });
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("marks a save the client-project wall or a failed policy read stopped", async () => {
    const policy = vi.fn<McpLearnDeps["policy"]>()
      .mockRejectedValueOnce(new Error("policy unreadable"))
      .mockResolvedValue({ ...EMPTY_OPERATOR_POLICY });
    const { all, receipts, run } = deps({ policy });
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-2" };
    await expect(runMcpLearnCall(caller(), request, all)).rejects.toThrow("policy unreadable");
    expect(receipts.get("mcp-c1:save-2")?.failed).toBe(true);
    await expect(runMcpLearnCall(caller(), { ...request, receiptOnly: true }, all)).resolves.toBeTruthy();
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("keeps a finished save's receipt when a later retry is refused", async () => {
    const { all, receipts, run } = deps();
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-3" };
    await runMcpLearnCall(caller(), request, all);
    await expect(runMcpLearnCall(caller({ learn: "off" }), { ...request, receiptOnly: true }, all)).rejects.toThrow();
    expect(receipts.get("mcp-c1:save-3")?.failed).toBeUndefined();
    await runMcpLearnCall(caller(), { ...request, receiptOnly: true }, all);
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("never makes a finished save runnable again when its receipt is gone and a retry is refused", async () => {
    const policy = vi.fn<McpLearnDeps["policy"]>().mockResolvedValue({ ...EMPTY_OPERATOR_POLICY });
    const { all, receipts, run } = deps({ policy });
    const request = { action: "learn.roadmap.save", input: save, requestId: "save-4" };
    await runMcpLearnCall(caller(), request, all);
    // Other app calls pushed the receipt out of the bounded history.
    receipts.delete("mcp-c1:save-4");
    policy.mockRejectedValueOnce(new Error("policy unreadable"));
    const retry = { ...request, receiptOnly: true };
    await expect(runMcpLearnCall(caller(), retry, all)).rejects.toThrow("policy unreadable");
    expect(receipts.has("mcp-c1:save-4")).toBe(false);
    await expect(runMcpLearnCall(caller(), retry, all)).rejects.toThrow("receipt is unavailable");
    expect(run).toHaveBeenCalledTimes(1);
  });

  it("keeps no marker for a refused read", async () => {
    const { all, receipts } = deps();
    const read = { action: "learn.status", input: {}, requestId: "r1" };
    await expect(runMcpLearnCall(caller({ learn: "off" }), read, all)).rejects.toThrow();
    expect(receipts.size).toBe(0);
  });

  it("never passes a local path in an error to the agent", async () => {
    const home = "/Users/sam/Vault/sources/courses/demo/pack.json";
    const errors = [
      new Error(`failed to open file at path: ${home} with error: Permission denied (os error 13)`),
      `EACCES: permission denied, open '${home}'`,
      new Error("C:\\Users\\sam\\courses\\demo\\pack.json is locked"),
      new Error("~/Vault/courses is not a folder"),
      new Error("\\\\nas\\vault\\courses is offline"),
      new Error(`Cannot open file://${home}`),
      new Error("Cannot open file:/Users/sam/Vault/pack.json"),
    ];
    for (const error of errors) {
      const { all } = deps({ run: vi.fn<McpLearnDeps["run"]>().mockRejectedValue(error) });
      for (const action of ["learn.pack.read", "learn.roadmap.save"]) {
        const input = action === "learn.pack.read" ? { pack: "demo" } : save;
        const failure = await runMcpLearnCall(caller(), { action, input, requestId: "e1" }, all).catch(e => e);
        expect(failure.message).toBe("MonoCode could not finish this Learn call. Open Learn in MonoCode to see why.");
      }
    }
    const policy = vi.fn<McpLearnDeps["policy"]>().mockRejectedValue(new Error(`cannot read ${home}`));
    const failure = await runMcpLearnCall(caller(), { action: "learn.status", input: {}, requestId: "e2" }, deps({ policy }).all)
      .catch(e => e);
    expect(failure.message).not.toMatch(/Users|Vault/);
  });

  it("keeps an error the agent can act on, with its links and ids", async () => {
    const messages = [
      "Use an http or https link for \"ftp://files.example/a/b\".",
      "Duplicate id \"unit-1/step-2\" in steps. Send each id once.",
      "Pick a Courses folder in Settings > Learn first.",
      "Send at most 256 KB of roadmap changes at a time.",
      "Pack changed on disk. Try again.",
      "No such file or directory (os error 2)",
    ];
    for (const message of messages) {
      const { all } = deps({ run: vi.fn<McpLearnDeps["run"]>().mockRejectedValue(new Error(message)) });
      await expect(runMcpLearnCall(caller(), { action: "learn.roadmap.save", input: save, requestId: "k1" }, all))
        .rejects.toThrow(message);
    }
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

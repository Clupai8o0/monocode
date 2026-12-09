import { existsSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { orchestrationFixture } from "./orchestration.testkit";
import { EngineOrchestrationHost } from "./orchestration";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("engine completion checks", () => {
  it("diffs untracked and binary worker files against the base without changing its index", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.call(lead, "delegate", { title: "diff", harness: "claude", model: "claude:sonnet-5", files: ["."], prompt: "[[fake:hang]]" });
    const run = () => f.engine.control.orchestrator.run(lead)!;
    await vi.waitFor(() => expect(run().tasks[0].workspace).toBeDefined());
    const task = run().tasks[0];
    const cwd = task.workspace!.checkoutCwd;
    writeFileSync(join(cwd, "new.txt"), "new text\n");
    writeFileSync(join(cwd, "image.bin"), Buffer.from([0, 1, 2, 3]));
    const { git } = await import("./orchestration.testkit");
    const index = git(cwd, "diff", "--cached");
    const diff = await new EngineOrchestrationHost(f.engine, f.engine.control).taskDiff(run(), task);
    expect(diff.files).toEqual(["image.bin", "new.txt"]);
    expect(diff.diff).toContain("+new text");
    expect(diff.diff).toContain("Binary files");
    expect(diff.diff).not.toContain("GIT binary patch");
    expect(git(cwd, "diff", "--cached")).toBe(index);
  });

  it("fails without done.txt, then verifies a correction and reviews through the other fake provider", async () => {
    const f = await orchestrationFixture(false, true);
    cleanups.push(() => f.close());
    const projectLink = join(f.directory, "project-link");
    symlinkSync(f.cwd, projectLink);
    writeFileSync(f.policyPath, JSON.stringify({ version: 1, projects: { [projectLink]: { verifyCommand: "test -f done.txt" } } }));
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.call(lead, "delegate", { title: "done", harness: "claude", model: "claude:sonnet-5", files: ["done.txt"], prompt: "[[fake:reply]]" });
    const task = () => f.engine.control.orchestrator.run(lead)!.tasks[0];
    await vi.waitFor(() => expect(task().status).toBe("failed"), { timeout: 10_000 });
    expect(task().verify).toMatchObject({ command: "test -f done.txt", passed: false, exitCode: 1 });
    expect(task().review).toBeUndefined();
    await f.call(lead, "message", { taskId: task().id, text: "[[fake:edit path=done.txt]]" });
    await vi.waitFor(() => expect(task().status).toBe("completed"), { timeout: 15_000 });
    expect(task().verify).toMatchObject({ passed: true, exitCode: 0 });
    expect(task().review).toMatchObject({ harness: "codex", text: expect.any(String) });
    expect("text" in task().review! && task().review.text.length).toBeGreaterThan(0);
    expect(existsSync(join(f.cwd, "done.txt"))).toBe(false);
    // The run file is written after the in-memory update.
    const saved = () => JSON.parse(readFileSync(join(f.directory, "orchestration", `${lead}.json`), "utf8"));
    await vi.waitFor(() => expect(saved().tasks[0].review?.harness).toBe("codex"));
  });
});

describe("engine model roles", () => {
  it("treats a client project reached through a symlink as client", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const link = join(f.directory, "client-link");
    symlinkSync(f.cwd, link);
    writeFileSync(f.policyPath, JSON.stringify({ version: 1, clientFolders: [], projects: { [realpathSync(f.cwd)]: { client: true } } }));
    const host = new EngineOrchestrationHost(f.engine, f.engine.control);
    const run = { cwd: link } as Parameters<typeof host.modelRoles>[0];
    expect(host.modelRoles(run).availability.client).toBe(true);
  });
});

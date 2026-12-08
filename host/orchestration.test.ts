import { readFileSync, existsSync, writeFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { orchestrationFixture, git } from "./orchestration.testkit";
import { parseCommand } from "./engine";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
  vi.unstubAllEnvs();
});

describe("host orchestration", () => {
  it.each([null, [], { maxWorkers: 0 }, { maxWorkers: 5 }, { maxWorkers: 1.5 }, { allowedHarnesses: ["wat"] }, { allowedHarnesses: [] }])("validates orchestration settings %j", (orchestrate) => {
    expect(() => parseCommand({ type: "create", commandId: "c", projectId: "p", harness: "claude", model: "claude:sonnet-5", runtimeMode: "full-access", orchestrate })).toThrow("Invalid orchestration settings");
  });

  it.each([false, true])("integrates a full fake-agent run, preserving the lead index and HEAD (TCP=%s)", async (tcp) => {
    const f = await orchestrationFixture(tcp);
    cleanups.push(() => f.close());
    const lead = f.create(true);
    const head = git(f.cwd, "rev-parse", "HEAD");
    const index = readFileSync(join(f.cwd, ".git/index"));
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    // Over TCP the JSON reply drops an undefined key, so check the value, not the key.
    const listed = await f.call(lead, "list") as { run: { status: string; cli?: string } };
    expect(listed.run.status).toBe("active");
    expect(listed.run.cli).toBeUndefined();
    for (const path of ["one.txt", "two.txt"]) {
      await f.call(lead, "delegate", { title: path, harness: "claude", model: "claude:sonnet-5", files: [path], prompt: `[[fake:edit path=${path}]]` });
    }
    await vi.waitFor(() => {
      expect(f.engine.control.orchestrator.run(lead)?.tasks.map((task) => task.status)).toEqual(["completed", "completed"]);
    }, { timeout: 10_000 });
    await f.call(lead, "wait", { timeoutSeconds: 0.1 });
    const tasks = f.engine.control.orchestrator.run(lead)!.tasks;
    expect(existsSync(join(f.cwd, "one.txt"))).toBe(false);
    for (const task of tasks) {
      expect(task.workspace?.checkoutCwd).toBe(join(f.directory, "worktrees", lead, task.id));
      expect(await f.call(lead, "review", { taskId: task.id })).toMatchObject({ integrated: true, cleaned: true });
      expect(existsSync(task.workspace!.checkoutCwd)).toBe(false);
    }
    expect(await f.call(lead, "finish")).toEqual({ finished: true });
    expect(readFileSync(join(f.cwd, "one.txt"), "utf8")).toBe("Written by fake-agent.\n");
    expect(readFileSync(join(f.cwd, "two.txt"), "utf8")).toBe("Written by fake-agent.\n");
    expect(git(f.cwd, "rev-parse", "HEAD")).toBe(head);
    expect(readFileSync(join(f.cwd, ".git/index"))).toEqual(index);
    expect(statSync(join(f.directory, "orchestration", `${lead}.json`)).mode & 0o777).toBe(0o600);
  });

  it("reloads active runs with interrupted tasks and retained worktrees", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.call(lead, "delegate", { title: "long", harness: "claude", model: "claude:sonnet-5", files: ["long.txt"], prompt: "[[fake:hang]]" });
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.tasks[0].workspace).toBeDefined());
    await f.restart();
    const run = f.engine.control.orchestrator.run(lead)!;
    expect(run.status).toBe("paused");
    expect(run.tasks[0].status).toBe("interrupted");
    expect(existsSync(run.tasks[0].workspace!.checkoutCwd)).toBe(true);
    expect(run.tasks[0].recoveryPrompt).toContain("retained worker checkout");
    f.send(lead, "[[fake:hang]] resume this run");
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.status).toBe("active"));
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.tasks[0].status).toBe("running"));
  });

  it("refuses deletion of an idle lead while its run still owns the checkout", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.engine.stopSession(lead);
    expect(() => f.engine.deleteSession(lead)).toThrow("Stop orchestration");
  });

  it("pauses retained workers when the owner cancels their lead", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.call(lead, "delegate", { title: "long", harness: "claude", model: "claude:sonnet-5", files: ["long.txt"], prompt: "[[fake:hang]]" });
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.tasks[0].workspace).toBeDefined());
    const worker = f.engine.control.orchestrator.run(lead)!.tasks[0].sessionId;
    await f.running(worker);
    await f.engine.stopSession(lead);
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.tasks[0].status).toBe("interrupted"));
    expect(f.engine.control.orchestrator.run(lead)?.status).toBe("paused");
    expect(f.engine.session(worker)?.status).toBe("idle");
    expect(f.engine.session(lead)?.status).toBe("idle");
  });

  it("pauses after an initial lead provider failure", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:crash]]");
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.status).toBe("paused"));
    expect(f.engine.session(lead)?.status).toBe("idle");
  });

  it("only resumes a paused run on an owner send, never on an Operator send or compact", async () => {
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:hang]] coordinate");
    await f.running(lead);
    await f.engine.stopSession(lead);
    const source = f.create();
    await expect(f.call(source, "sessions.send", { sessionId: lead, prompt: "resume" }, "app")).rejects.toThrow("Resume or stop orchestration");
    expect(() => f.engine.command({ type: "compact", commandId: "compact-paused", sessionId: lead })).toThrow("Resume or stop orchestration");
    expect(f.engine.control.orchestrator.run(lead)?.status).toBe("paused");
  });

  it("retains undelivered worker results after an automatic lead continuation fails", async () => {
    vi.stubEnv("FAKE_AGENT_SCENARIO", "crash");
    const f = await orchestrationFixture();
    cleanups.push(() => f.close());
    const lead = f.create(true);
    f.send(lead, "[[fake:reply]] coordinate");
    await f.running(lead);
    await vi.waitFor(() => expect(f.engine.session(lead)?.status).toBe("idle"));
    await f.call(lead, "delegate", { title: "edit", harness: "claude", model: "claude:sonnet-5", files: ["one.txt"], prompt: "[[fake:edit path=one.txt]]" });
    await vi.waitFor(() => expect(f.engine.control.orchestrator.run(lead)?.status).toBe("paused"), { timeout: 5000 });
    expect(f.engine.control.orchestrator.run(lead)?.tasks[0]).toMatchObject({ status: "completed", delivered: false });
  });
});

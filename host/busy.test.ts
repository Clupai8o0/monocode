import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { orchestrationFixture } from "./orchestration.testkit";
import { TERMINALS_WORK } from "./terminals";

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

it("counts the turns an update would cut off", async () => {
  const f = await orchestrationFixture();
  cleanups.push(() => f.close());
  expect(f.engine.busyCount).toBe(0);
  const quick = f.create();
  f.send(quick, "[[fake:reply]] hello");
  await vi.waitFor(() => expect(f.store.session(quick).status).toBe("idle"));
  expect(f.engine.busyCount).toBe(0);
  const first = f.create();
  const second = f.create();
  f.send(first, "[[fake:hang]]");
  await f.running(first);
  expect(f.engine.busyCount).toBe(1);
  f.send(second, "[[fake:hang]]");
  await f.running(second);
  expect(f.engine.busyCount).toBe(2);
});

it("counts a git step and a push as work, and takes neither once it has closed", async () => {
  const f = await orchestrationFixture();
  cleanups.push(() => f.close());
  const projectId = f.store.projects()[0].id;
  let endStep!: () => void;
  let endPush!: () => void;
  const step = f.engine.withIdleProject(projectId, () => new Promise<void>((resolve) => {
    endStep = resolve;
  }));
  const push = f.engine.whileBusy(() => new Promise<void>((resolve) => {
    endPush = resolve;
  }));
  expect(f.engine.busyCount).toBe(2);
  expect(f.engine.closeIfIdle()).toBe(false);
  endStep();
  await step;
  expect(f.engine.busyCount).toBe(1);
  expect(f.engine.closeIfIdle()).toBe(false);
  endPush();
  await push;
  expect(f.engine.busyCount).toBe(0);
  expect(f.engine.closeIfIdle()).toBe(true);
  await expect(f.engine.withIdleProject(projectId, async () => {})).rejects.toThrow("Host is stopping");
  await expect(f.engine.whileBusy(async () => {})).rejects.toThrow("Host is stopping");
});

it.runIf(TERMINALS_WORK)("leaves a phone's open terminal running, and opens none once it has closed", async () => {
  const f = await orchestrationFixture();
  cleanups.push(() => f.close());
  const place = { projectId: f.store.projects()[0].id, cwd: f.cwd };
  const { id } = f.engine.terminals.open("phone", place, 80, 24);
  expect(f.engine.busyCount).toBe(1);
  expect(f.engine.closeIfIdle()).toBe(false);
  // Refused, so the next one still opens.
  const second = f.engine.terminals.open("phone", place, 80, 24);
  expect(f.engine.busyCount).toBe(2);
  f.engine.terminals.close("phone", id);
  f.engine.terminals.close("phone", second.id);
  expect(f.engine.busyCount).toBe(0);
  expect(f.engine.closeIfIdle()).toBe(true);
  expect(() => f.engine.terminals.open("phone", place, 80, 24)).toThrow("Host is stopping");
  await expect(f.engine.sources.clone("phone", { from: "me/app", folder: f.cwd }, { hides: () => false, hidesRepo: () => false }))
    .rejects.toThrow("Host is stopping");
});

it("counts a worker's check between turns as work", async () => {
  const f = await orchestrationFixture();
  cleanups.push(() => f.close());
  // The check waits for this file, so the test decides when it ends.
  const gate = join(f.directory, "check-may-end");
  const verifyCommand = `while [ ! -f '${gate}' ]; do sleep 0.1; done`;
  writeFileSync(f.policyPath, JSON.stringify({ version: 1, projects: { [f.cwd]: { verifyCommand } } }));
  const lead = f.create(true);
  f.send(lead, "[[fake:hang]] coordinate");
  await f.running(lead);
  expect(f.engine.busyCount).toBe(1);
  await f.call(lead, "delegate", { title: "done", harness: "claude", model: "claude:sonnet-5", files: ["done.txt"], prompt: "[[fake:reply]]" });
  const task = () => f.engine.control.orchestrator.run(lead)!.tasks[0];
  // The worker's own turn is over and only its check runs. An update now would stop the check half way.
  await vi.waitFor(() => {
    expect(f.store.session(task().sessionId!).status).toBe("idle");
    expect(task().status).toBe("running");
    expect(f.engine.control.orchestrator.working).toBe(true);
    expect(f.engine.busyCount).toBe(2);
  }, { timeout: 10_000, interval: 20 });
  expect(f.engine.closeIfIdle()).toBe(false);
  writeFileSync(gate, "");
  await vi.waitFor(() => expect(task().status).toBe("completed"), { timeout: 15_000 });
  await vi.waitFor(() => expect(f.engine.busyCount).toBe(1), { timeout: 5_000 });
  await f.engine.stopSession(lead);
  await vi.waitFor(() => expect(f.engine.busyCount).toBe(0), { timeout: 5_000 });
  expect(f.engine.closeIfIdle()).toBe(true);
});

it("closes for an update only while nothing runs, and then takes no new turn", async () => {
  const f = await orchestrationFixture();
  cleanups.push(() => f.close());
  const working = f.create();
  const waiting = f.create();
  f.send(working, "[[fake:hang]]");
  await f.running(working);
  expect(f.engine.closeIfIdle()).toBe(false);
  // Refused: the machine goes on as before.
  f.send(waiting, "[[fake:reply]] still here");
  await vi.waitFor(() => expect(f.store.session(waiting).status).toBe("idle"));
  await f.engine.stopSession(working);
  await vi.waitFor(() => expect(f.engine.busyCount).toBe(0));
  expect(f.engine.closeIfIdle()).toBe(true);
  // From here to the stop no turn can begin, so the stop cuts nothing off.
  expect(() => f.send(waiting, "[[fake:reply]] too late")).toThrow("Host is stopping");
  expect(f.engine.busyCount).toBe(0);
});

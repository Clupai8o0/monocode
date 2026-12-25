import { afterEach, expect, it, vi } from "vitest";
import { orchestrationFixture } from "./orchestration.testkit";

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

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

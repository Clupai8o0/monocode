import { describe, expect, it, vi } from "vitest";
import { MachineLink } from "./machineLink";
import type { CommandReceipt, HostCommand } from "./protocol";

vi.mock("./connections", () => ({ remoteRequest: vi.fn() }));

type Call = {
  method: string;
  params: Record<string, unknown>;
  resolve: (value: unknown) => void;
  reject: (error: unknown) => void;
};

function harness(seed?: Record<string, string>) {
  let time = 1_000_000;
  let nextId = 1;
  const timers = new Map<number, { at: number; fn: () => void }>();
  const calls: Call[] = [];
  const data = new Map<string, string>(Object.entries(seed ?? {}));
  let storageFails = false;
  const storage = {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => {
      if (storageFails) {
        throw new Error("quota");
      }
      data.set(k, v);
    },
    removeItem: (k: string) => {
      data.delete(k);
    },
  };
  const deps = {
    request: <T,>(method: string, params: Record<string, unknown>) =>
      new Promise<T>((resolve, reject) => {
        calls.push({
          method,
          params,
          resolve: resolve as (v: unknown) => void,
          reject,
        });
      }),
    now: () => time,
    setTimeout: (fn: () => void, ms: number) => {
      const id = nextId++;
      timers.set(id, { at: time + ms, fn });
      return id;
    },
    clearTimeout: (h: unknown) => {
      timers.delete(h as number);
    },
    storage,
  };
  /** Moves the clock; fires due timers in order. */
  const advance = (ms: number) => {
    const end = time + ms;
    for (;;) {
      const due = [...timers.entries()]
        .filter(([, t]) => t.at <= end)
        .sort((a, b) => a[1].at - b[1].at)[0];
      if (!due) {
        break;
      }
      timers.delete(due[0]);
      time = Math.max(time, due[1].at);
      due[1].fn();
    }
    time = end;
  };
  /** Jumps the clock without firing anything (the Mac slept). */
  const jump = (ms: number) => {
    time += ms;
  };
  const flush = async () => {
    for (let i = 0; i < 10; i++) {
      await Promise.resolve();
    }
  };
  const link = () => new MachineLink("m1", deps);
  const pendingCalls = (method?: string) =>
    calls.filter((c) => !method || c.method === method);
  const last = () => calls[calls.length - 1];
  /** The latest dispatch; a watch may have been issued after it. */
  const lastDispatch = () =>
    calls.filter((c) => c.method === "commands.dispatch").at(-1)!;
  return {
    calls, timers, data, deps, advance, jump, flush, link, last, lastDispatch, pendingCalls,
    failStorage: (v: boolean) => {
      storageFails = v;
    },
  };
}

const desc = (bootId = "b1", extra: Record<string, unknown> = {}) => ({
  capabilities: ["sessions.watch"],
  boot: { bootId, startedAt: 1, ...extra },
});
const watchResult = (over: Record<string, unknown> = {}) => ({
  bootId: "b1",
  listRevision: 1,
  changed: [],
  timedOut: true,
  ...over,
});
const cmd = (id: string) =>
  ({ type: "create", commandId: id }) as unknown as HostCommand;
const receipt = (id: string): CommandReceipt => ({
  commandId: id,
  sessionId: "s",
  revision: 1,
});

async function online(h: ReturnType<typeof harness>, link: MachineLink) {
  link.start();
  h.last().resolve(desc());
  await h.flush();
}

describe("MachineLink", () => {
  it("describes then watches; a changed session fires once", async () => {
    const h = harness();
    const link = h.link();
    const cb = vi.fn();
    link.track("a", 1, cb);
    link.start();
    expect(h.calls[0].method).toBe("environment.describe");
    h.calls[0].resolve(desc());
    await h.flush();
    expect(h.calls[1].method).toBe("sessions.watch");
    expect(h.calls[1].params.known).toEqual({ a: 1 });
    h.calls[1].resolve(watchResult({ changed: [{ id: "a", revision: 5 }] }));
    await h.flush();
    expect(cb).toHaveBeenCalledTimes(1);
    expect(cb).toHaveBeenCalledWith(5);
    expect(h.calls[2].method).toBe("sessions.watch");
    expect(h.calls[2].params.known).toEqual({ a: 5 });
    link.stop();
  });

  it("fires list callbacks on change, not on the first answer", async () => {
    const h = harness();
    const link = h.link();
    const cb = vi.fn();
    link.onListChange(cb);
    await online(h, link);
    h.last().resolve(watchResult({ listRevision: 1 }));
    await h.flush();
    expect(cb).not.toHaveBeenCalled();
    h.last().resolve(watchResult({ listRevision: 2 }));
    await h.flush();
    expect(cb).toHaveBeenCalledTimes(1);
    link.stop();
  });

  it("a new bootId sets restart and fires NaN until acked", async () => {
    const h = harness();
    const link = h.link();
    const cb = vi.fn();
    const list = vi.fn();
    link.track("a", 1, cb);
    link.onListChange(list);
    await online(h, link);
    h.last().resolve(watchResult({ bootId: "b2" }));
    await h.flush();
    expect(h.last().method).toBe("environment.describe");
    h.last().resolve(
      desc("b2", { lastStop: { at: null, reason: "update" } }),
    );
    await h.flush();
    expect(link.state().restart).toMatchObject({ reason: "update", at: null });
    expect(cb).toHaveBeenCalledWith(Number.NaN);
    // The new host's list revisions start over, so the list reloads.
    expect(list).toHaveBeenCalled();
    link.ackRestart();
    expect(link.state().restart).toBeUndefined();
    link.stop();
  });

  it("defaults the restart reason to crashed", async () => {
    const h = harness();
    const link = h.link();
    await online(h, link);
    h.last().resolve(watchResult({ bootId: "b2" }));
    await h.flush();
    h.last().resolve(desc("b2"));
    await h.flush();
    expect(link.state().restart?.reason).toBe("crashed");
    link.stop();
  });

  it("backs off 1, 2, 4, 8, 10 s and recovers", async () => {
    const h = harness();
    const link = h.link();
    link.start();
    const delays = [1000, 2000, 4000, 8000, 10000, 10000];
    for (const delay of delays) {
      const before = h.calls.length;
      h.last().reject(new Error("Machine is unreachable: x"));
      await h.flush();
      expect(link.state()).toMatchObject({
        online: false,
        error: "Machine is unreachable: x",
      });
      h.advance(delay - 1);
      expect(h.calls.length).toBe(before);
      h.advance(1);
      expect(h.calls.length).toBe(before + 1);
      expect(h.last().method).toBe("environment.describe");
    }
    h.last().resolve(desc());
    await h.flush();
    expect(link.state().online).toBe(true);
    expect(link.state().error).toBeUndefined();
    link.stop();
  });

  it("a clock jump re-describes at once and ignores the stale watch", async () => {
    const h = harness();
    const link = h.link();
    await online(h, link);
    const stale = h.last();
    expect(stale.method).toBe("sessions.watch");
    h.jump(120_000);
    const before = h.calls.length;
    h.advance(5_000);
    expect(h.calls.length).toBe(before + 1);
    expect(h.last().method).toBe("environment.describe");
    const cb = vi.fn();
    link.onListChange(cb);
    stale.resolve(watchResult({ listRevision: 9 }));
    stale.reject; // settled already
    await h.flush();
    expect(h.calls.length).toBe(before + 1);
    expect(cb).not.toHaveBeenCalled();
    link.stop();
  });

  it("a stale failure does not mark the link offline", async () => {
    const h = harness();
    const link = h.link();
    await online(h, link);
    const stale = h.last();
    link.wake("focus");
    stale.reject(new Error("old"));
    await h.flush();
    expect(link.state().online).toBe(true);
    link.stop();
  });

  it("sends offline commands in order, one at a time", async () => {
    const h = harness();
    const link = h.link();
    const done = ["a", "b", "c"].map((id) => link.enqueue(cmd(id)));
    expect(link.pending().map((c) => c.commandId)).toEqual(["a", "b", "c"]);
    expect(JSON.parse(h.data.get("monocode.remote-outbox.v1:m1")!)).toHaveLength(3);
    expect(h.calls).toHaveLength(0);
    link.start();
    h.last().resolve(desc());
    await h.flush();
    const dispatches = () => h.pendingCalls("commands.dispatch");
    expect(dispatches()).toHaveLength(1);
    for (const id of ["a", "b", "c"]) {
            expect(h.lastDispatch().params.commandId).toBe(id);
      h.lastDispatch().resolve(receipt(id));
      await h.flush();
    }
    expect(dispatches()).toHaveLength(3);
    expect(await Promise.all(done)).toEqual(["a", "b", "c"].map(receipt));
    expect(h.data.has("monocode.remote-outbox.v1:m1")).toBe(false);
    link.stop();
  });

  it("resends with the same commandId after a transport error", async () => {
    const h = harness();
    const link = h.link();
    await online(h, link);
    const first = link.enqueue(cmd("a"));
    const second = link.enqueue(cmd("b"));
    await h.flush();
    expect(h.pendingCalls("commands.dispatch")).toHaveLength(1);
    h.lastDispatch().reject(new Error("Machine is unreachable: x"));
    await h.flush();
    expect(link.state().online).toBe(false);
    expect(link.pending().map((c) => c.commandId)).toEqual(["a", "b"]);
    h.advance(1000);
    h.last().resolve(desc());
    await h.flush();
    expect(h.lastDispatch().params.commandId).toBe("a");
    h.lastDispatch().resolve(receipt("a"));
    await h.flush();
    expect(h.lastDispatch().params.commandId).toBe("b");
    h.lastDispatch().resolve(receipt("b"));
    await h.flush();
    expect((await first).commandId).toBe("a");
    expect((await second).commandId).toBe("b");
    expect(h.pendingCalls("commands.dispatch")).toHaveLength(3);
    link.stop();
  });

  it("drops a host-rejected command and sends the next", async () => {
    const h = harness();
    const link = h.link();
    await online(h, link);
    const first = link.enqueue(cmd("a"));
    const second = link.enqueue(cmd("b"));
    const caught = first.catch((e: Error) => e.message);
    await h.flush();
    h.lastDispatch().reject(new Error("Host rejected request: bad"));
    await h.flush();
    expect(await caught).toBe("Host rejected request: bad");
    expect(h.lastDispatch().params.commandId).toBe("b");
    h.lastDispatch().resolve(receipt("b"));
    await h.flush();
    expect((await second).commandId).toBe("b");
    expect(link.pending()).toEqual([]);
    expect(link.state().online).toBe(true);
    link.stop();
  });

  it("rejects when storage is full", async () => {
    const h = harness();
    const link = h.link();
    h.failStorage(true);
    await expect(link.enqueue(cmd("a"))).rejects.toThrow(
      "Cannot save your request locally. Free up app storage before sending.",
    );
    expect(link.pending()).toEqual([]);
  });

  it("flushes stored commands on start in a new link", async () => {
    const h = harness();
    const old = h.link();
    void old.enqueue(cmd("a")).catch(() => undefined);
    void old.enqueue(cmd("b")).catch(() => undefined);
    const fresh = h.link();
    const settled = vi.fn();
    fresh.onSettled(settled);
    fresh.start();
    h.last().resolve(desc());
    await h.flush();
    expect(h.lastDispatch().params.commandId).toBe("a");
    h.lastDispatch().resolve(receipt("a"));
    await h.flush();
    h.lastDispatch().resolve(receipt("b"));
    await h.flush();
    expect(settled).toHaveBeenCalledTimes(2);
    expect(settled).toHaveBeenCalledWith("a", receipt("a"));
    expect(fresh.pending()).toEqual([]);
    fresh.stop();
  });

  it("cancels before the first attempt, refuses after", async () => {
    const h = harness();
    const link = h.link();
    const a = link.enqueue(cmd("a"));
    const caught = a.catch((e: Error) => e.message);
    void link.enqueue(cmd("b")).catch(() => undefined);
    expect(link.cancel("a")).toBe(true);
    expect(await caught).toBe("Cancelled");
    expect(link.pending().map((c) => c.commandId)).toEqual(["b"]);
    link.start();
    h.last().resolve(desc());
    await h.flush();
    expect(h.lastDispatch().params.commandId).toBe("b");
    expect(link.cancel("b")).toBe(false);
    link.stop();
  });

  it("legacy host: no watch calls, callbacks every 3 s", async () => {
    const h = harness();
    const link = h.link();
    const cb = vi.fn();
    link.track("a", 4, cb);
    link.start();
    h.last().resolve({ capabilities: [], boot: { bootId: "b1", startedAt: 1 } });
    await h.flush();
    expect(link.state().legacy).toBe(true);
    const describes = () => h.calls.filter((c) => c.method === "environment.describe").length;
    for (let i = 1; i <= 2; i++) {
      h.advance(2_999);
      expect(cb).toHaveBeenCalledTimes(i - 1);
      h.advance(1);
      expect(cb).toHaveBeenCalledTimes(i);
      expect(cb).toHaveBeenLastCalledWith(4);
      await h.flush();
    }
    // Ticks inside 15 s only read; the host is described again after that.
    expect(describes()).toBe(1);
    for (let i = 0; i < 4; i++) {
      h.advance(3_000);
      await h.flush();
    }
    expect(describes()).toBe(2);
    expect(h.pendingCalls("sessions.watch")).toHaveLength(0);
    link.stop();
  });

  it("legacy host: a running turn is read every 750 ms, even across re-tracking", async () => {
    const h = harness();
    const link = h.link();
    const cb = vi.fn();
    let untrack = link.track("a", 4, cb);
    link.start();
    h.last().resolve({ capabilities: [], boot: { bootId: "b1", startedAt: 1 } });
    await h.flush();
    link.setRunning("a", true);
    h.advance(3_000);
    await h.flush();
    const before = cb.mock.calls.length;
    untrack();
    untrack = link.track("a", 4, cb);
    h.advance(3_000);
    await h.flush();
    expect(cb.mock.calls.length - before).toBeGreaterThanOrEqual(3);
    link.setRunning("a", false);
    untrack();
    link.stop();
  });

  it("tracking a new session replaces the watch in flight", async () => {
    const h = harness();
    const link = h.link();
    link.start();
    h.last().resolve(desc());
    await h.flush();
    const stale = h.last();
    expect(stale.method).toBe("sessions.watch");
    const cb = vi.fn();
    link.track("s9", 3, cb);
    const fresh = h.last();
    expect(fresh.method).toBe("sessions.watch");
    expect(fresh).not.toBe(stale);
    expect(fresh.params.known).toEqual({ s9: 3 });
    stale.resolve({ bootId: "b1", listRevision: 1, changed: [{ id: "s9", revision: 99 }], timedOut: false });
    await h.flush();
    expect(cb).not.toHaveBeenCalled();
    fresh.resolve({ bootId: "b1", listRevision: 1, changed: [{ id: "s9", revision: 4 }], timedOut: false });
    await h.flush();
    expect(cb).toHaveBeenCalledWith(4);
    link.stop();
  });

  it("stop() leaves no timers", async () => {
    const h = harness();
    const link = h.link();
    link.start();
    h.last().reject(new Error("down"));
    await h.flush();
    expect(h.timers.size).toBeGreaterThan(0);
    link.stop();
    expect(h.timers.size).toBe(0);
  });
});

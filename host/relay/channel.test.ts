import { afterEach, expect, it, vi } from "vitest";
import type { HostRpc } from "../server";
import { HostStore } from "../store";
import { Close, Kind, PART_BYTES, PhoneChannel, WINDOW_BYTES } from "./channel";
import { newKeyPair, type KeyPair } from "./noise";
import { TestPhone } from "./phone.testkit";

const cleanups: (() => void)[] = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  vi.useRealTimers();
});

const tick = () => new Promise<void>((resolve) => setImmediate(resolve));

function machine(rpc: HostRpc = async (input) => ({ status: 200, body: JSON.stringify({ result: input.method }) })) {
  const store = new HostStore(":memory:");
  const keys = newKeyPair();
  const room = "r".repeat(43);
  cleanups.push(() => store.close());
  const connect = (who: { code?: string; keys?: KeyPair; name?: string; room?: string; machineKey?: Buffer }) => {
    const sent: Buffer[] = [];
    const closed: number[] = [];
    const channel = new PhoneChannel({
      room, keys, machineName: "Mac", store, rpc,
      send: (record) => {
        sent.push(record);
        phone.receive(record);
      },
      close: (code) => closed.push(code),
    });
    const phone = new TestPhone({ room, machineKey: keys.publicKey, ...who, send: (record) => channel.receive(record) });
    cleanups.unshift(() => channel.end());
    return { phone, channel, sent, closed };
  };
  /** A phone that scanned a code before. */
  const known = () => {
    const first = connect({ code: store.addPhoneCode(["chat"]).secret });
    first.phone.start();
    return connect({ keys: first.phone.keys });
  };
  return { store, room, connect, known };
}

it("adds a phone with a code and knows it from then on", async () => {
  const { store, connect } = machine();
  const { secret } = store.addPhoneCode(["chat", "files"]);
  const first = connect({ code: secret, name: "  Sam\u202e\n's phone " + "x".repeat(80) });
  first.phone.start();
  const hello = await first.phone.ready;
  expect(hello).toMatchObject({ environmentId: store.environmentId, name: "Mac" });
  expect(store.phone({ id: hello.device })).toMatchObject({ rights: ["chat", "files"], name: ("Sam's phone " + "x".repeat(80)).slice(0, 64) });
  // Not proven yet: message 1 alone could be a recording.
  expect(first.channel.phone).toBeUndefined();
  expect(store.devices().find(({ id }) => id === hello.device)?.lastSeen).toBeUndefined();
  expect(await first.phone.call("projects.list")).toMatchObject({ status: 200, result: "projects.list" });
  expect(first.channel.phone?.id).toBe(hello.device);
  expect(store.devices().find(({ id }) => id === hello.device)?.lastSeen).toBeGreaterThan(0);

  const again = connect({ keys: first.phone.keys });
  again.phone.start();
  expect((await again.phone.ready).device).toBe(hello.device);
});

it("turns away strangers, used and wrong codes, and other rooms", () => {
  const { store, connect } = machine();
  const refused = (who: Parameters<typeof connect>[0]) => {
    const { phone, closed, sent } = connect(who);
    phone.start();
    expect(sent).toEqual([]);
    return closed;
  };
  expect(refused({ code: Buffer.alloc(32, 7).toString("base64url") })).toEqual([Close.badCode]);
  const { secret } = store.addPhoneCode(["chat"]);
  expect(refused({ code: secret, room: "s".repeat(43) })).toEqual([Close.badCode]);
  expect(refused({ code: secret, machineKey: newKeyPair().publicKey })).toEqual([Close.badCode]);
  connect({ code: secret }).phone.start();
  expect(refused({ code: secret })).toEqual([Close.badCode]);
  expect(store.devices()).toHaveLength(1);
});

it("tells a phone it doesn't know so under the seal, and nothing else", () => {
  const { store, connect } = machine();
  const { phone, channel, closed, sent } = connect({});
  const record = phone.start();
  expect(phone.refused).toBe("revoked");
  expect(sent).toHaveLength(1);
  expect(closed).toEqual([Close.unknownPhone]);
  expect(channel.phone).toBeUndefined();
  channel.receive(record);
  expect(sent).toHaveLength(1);
  expect(store.devices()).toEqual([]);
});

it("gives the same phone the same answer when it tries its code again", async () => {
  const { store, connect } = machine();
  const { secret } = store.addPhoneCode(["chat"]);
  const first = connect({ code: secret });
  const record = first.phone.start();
  const again = connect({ code: secret, keys: first.phone.keys });
  again.phone.start();
  expect((await again.phone.ready).device).toBe((await first.phone.ready).device);
  // A recording of message 1 gets an answer it can't use.
  const replay = connect({});
  replay.phone.receive = () => {};
  replay.channel.receive(record);
  expect(replay.channel.phone).toBeUndefined();
  replay.channel.receive(Buffer.alloc(40));
  expect(replay.closed).toEqual([Close.badRecord]);
});

it("closes on anything that breaks the protocol", async () => {
  const { connect, known } = machine();
  for (const record of [Buffer.alloc(0), Buffer.from([1]), Buffer.from([2, 1, 0]), Buffer.from([1, 3, 0]), Buffer.alloc(300, 1)]) {
    const { channel, closed } = connect({});
    channel.receive(record);
    channel.receive(record);
    expect(closed).toHaveLength(1);
  }
  const empty = Buffer.alloc(0);
  const four = Buffer.from([0, 0, 0, 1]);
  const cases: [number, number, Buffer][] = [
    [Kind.requestEnd, 0, empty], // Stream numbers start at 1.
    [Kind.response, 1, empty], // Only the machine answers.
    [Kind.ack, 0, four], // More than was sent.
    [Kind.ack, 0, empty],
    [Kind.ping, 1, empty],
    [Kind.ping, 0, four],
    [Kind.pong, 0, empty], // Only the machine answers.
    [10, 0, empty],
    [Kind.request, 1, Buffer.alloc(PART_BYTES + 1)],
  ];
  for (const [kind, stream, payload] of cases) {
    const { phone, closed } = known();
    phone.start();
    phone.record(kind, stream, payload);
    expect(closed, `kind ${kind}`).toEqual([Close.badRecord]);
  }
  const { phone, closed } = known();
  phone.start();
  await phone.call("one");
  phone.record(Kind.requestEnd, 1, empty);
  expect(closed).toEqual([Close.badRecord]);
});

it("carries long requests and answers whole, in parts that wait for the phone", async () => {
  const { known } = machine(async (input) => ({ status: 200, body: JSON.stringify({ result: String(input.params).repeat(3) }) }));
  const { phone, channel, closed } = known();
  phone.start();
  const text = "å".repeat(400_000);
  const { result } = await phone.call("echo", text);
  expect(result === text.repeat(3)).toBe(true);

  phone.silent = true;
  const before = phone.seen.length;
  const waiting = phone.call("echo", text);
  await tick();
  await tick();
  const parts = phone.seen.slice(before).filter(([kind]) => kind === Kind.response).length;
  expect(parts).toBeGreaterThan(5);
  expect(parts * PART_BYTES).toBeLessThanOrEqual(WINDOW_BYTES + PART_BYTES);
  phone.silent = false;
  phone.acknowledge();
  expect((await waiting).result === text.repeat(3)).toBe(true);
  expect(closed).toEqual([]);
  expect(channel.phone).toBeDefined();
});

it("packs tiny request parts together without losing bytes at a part boundary", async () => {
  const rpc = vi.fn(async () => ({ status: 200, body: "{}" }));
  const { phone, channel, closed } = machine(rpc).known();
  phone.start();
  phone.record(Kind.request, 1, Buffer.from("{\"method\":\""));
  const byte = Buffer.from("x");
  for (let i = 0; i < 1024; i++) phone.record(Kind.request, 1, byte);
  phone.record(Kind.request, 1, Buffer.alloc(PART_BYTES, "y"));
  expect(channel["incoming"].get(1)!.parts).toHaveLength(2);
  phone.record(Kind.requestEnd, 1, Buffer.from("\"}"));
  await tick();
  expect(closed).toEqual([]);
  expect(rpc).toHaveBeenCalledWith({ method: "x".repeat(1024) + "y".repeat(PART_BYTES) },
    expect.anything(), expect.anything());
});

it("lets a short answer pass a long one", async () => {
  const { known } = machine(async (input) => ({ status: 200, body: JSON.stringify({ result: "x".repeat(input.method === "long" ? 2_000_000 : 3) }) }));
  const { phone } = known();
  phone.start();
  phone.silent = true;
  const long = phone.send({ method: "long" });
  await tick();
  const short = phone.send({ method: "short" });
  await tick();
  phone.silent = false;
  phone.acknowledge();
  await Promise.all([long.answer, short.answer]);
  const end = (stream: number) => phone.seen.findIndex(([kind, at]) => kind === Kind.responseEnd && at === stream);
  const parts = phone.seen.slice(end(short.stream)).filter(([, stream]) => stream === long.stream).length;
  expect(parts).toBeGreaterThan(40);
});

it("stops work the phone no longer wants", async () => {
  const stopped = vi.fn();
  const { known } = machine((input, _caller, signal) => new Promise((resolve) => {
    if (input.method !== "wait") {
      resolve({ status: 200, body: "{}" });
      return;
    }
    signal.addEventListener("abort", () => {
      stopped();
      resolve({ status: 400, body: "{}" });
    });
  }));
  const { phone, channel } = known();
  phone.start();
  phone.send({ method: "wait" }).cancel();
  await tick();
  expect(stopped).toHaveBeenCalledTimes(1);
  expect((await phone.call("next")).status).toBe(200);
  expect(phone.seen.map(([, stream]) => stream)).not.toContain(1);
  phone.send({ method: "wait" });
  channel.end();
  expect(stopped).toHaveBeenCalledTimes(2);
});

it("answers nonsense without ending, and ends a phone that asks too much", async () => {
  const { known } = machine(() => new Promise(() => {}));
  const { phone, closed } = known();
  phone.start();
  for (const input of ["not json", "[]", "null", "7"]) {
    expect(await phone.send(input).answer).toMatchObject({ status: 400, error: "Invalid request" });
  }
  for (let i = 0; i < 32; i++) phone.send({ method: "wait" });
  expect(closed).toEqual([]);
  phone.send({ method: "one more" });
  expect(closed).toEqual([Close.tooMany]);

  const big = known();
  big.phone.start();
  for (let sent = 0; sent <= 8 * 1024 * 1024 && !big.closed.length; sent += PART_BYTES) {
    big.phone.record(Kind.request, 1, Buffer.alloc(PART_BYTES));
  }
  expect(big.closed).toEqual([Close.tooLarge]);
});

it("counts work the phone gave up until it is really over", async () => {
  let started = 0;
  const finish: (() => void)[] = [];
  const { known } = machine(() => {
    started++;
    return new Promise((resolve) => finish.push(() => resolve({ status: 200, body: "{}" })));
  });
  const { phone, closed } = known();
  phone.start();
  for (let i = 0; i < 100; i++) phone.send({ method: "slow" }).cancel();
  expect(started).toBe(64);
  expect(await phone.call("next")).toMatchObject({ status: 503, error: "The computer is busy. Try again" });
  for (const done of finish.splice(0)) done();
  await tick();
  const next = phone.call("next");
  finish[0]();
  expect((await next).status).toBe(200);
  expect(closed).toEqual([]);
});

it("holds only so much for a phone that doesn't take it", async () => {
  const body = JSON.stringify({ result: "x".repeat(20 * 1024 * 1024) });
  const { known } = machine(async () => ({ status: 200, body }));
  const { phone, closed } = known();
  phone.start();
  phone.silent = true;
  const long = [1, 2, 3].map(() => phone.send({ method: "long" }));
  await tick();
  const refused = phone.send({ method: "long" });
  await tick();
  for (const { cancel } of long) cancel();
  phone.silent = false;
  phone.acknowledge();
  expect(await refused.answer).toMatchObject({ status: 503 });
  expect((await phone.call("long")).status).toBe(200);
  expect(closed).toEqual([]);
});

it("keeps going when the time a phone was seen can't be saved", async () => {
  const { store, known } = machine();
  const { phone, channel, closed } = known();
  phone.start();
  vi.spyOn(store, "phoneSeen").mockImplementation(() => {
    throw new Error("database or disk is full");
  });
  expect((await phone.call("one")).status).toBe(200);
  const lookup = vi.spyOn(store, "phone").mockImplementation(() => {
    throw new Error("disk I/O error");
  });
  channel.checkDevice();
  lookup.mockRestore();
  expect(closed).toEqual([]);
  channel.end();
});

it("says goodbye under the seal when the phone is removed", async () => {
  const { store, known } = machine();
  const { phone, channel, closed } = known();
  phone.start();
  await phone.call("one");
  channel.checkDevice();
  expect(closed).toEqual([]);
  store.revokeDevice((await phone.ready).device);
  channel.checkDevice();
  expect(phone.bye).toBe("revoked");
  expect(closed).toEqual([Close.unknownPhone]);
});

it("answers a ping at once, even when the phone's window is full", async () => {
  const { known } = machine(async () => ({ status: 200, body: JSON.stringify({ result: "x".repeat(1_000_000) }) }));
  const { phone, closed } = known();
  phone.start();
  phone.silent = true;
  phone.send({ method: "long" });
  await new Promise((resolve) => setTimeout(resolve, 10));
  phone.record(Kind.ping, 0, Buffer.alloc(0));
  expect(phone.seen.at(-1)).toEqual([Kind.pong, 0]);
  expect(closed).toEqual([]);
});

it("ends a phone that never starts, or goes silent", () => {
  vi.useFakeTimers();
  const { connect, known } = machine();
  const late = connect({});
  vi.advanceTimersByTime(10_000);
  expect(late.closed).toEqual([Close.silent]);
  const { phone, closed } = known();
  phone.start();
  vi.advanceTimersByTime(80_000);
  phone.record(Kind.cancel, 99, Buffer.alloc(0));
  vi.advanceTimersByTime(80_000);
  expect(closed).toEqual([]);
  vi.advanceTimersByTime(10_000);
  expect(closed).toEqual([Close.silent]);
});

it("drops what still waits for a phone when it has to connect again", async () => {
  const { known } = machine(async () => ({ status: 200, body: JSON.stringify({ result: "x".repeat(2 * WINDOW_BYTES) }) }));
  const { phone, channel, sent, closed } = known();
  phone.start();
  phone.silent = true;
  void phone.send({ method: "long" });
  await tick();
  const before = sent.length;
  channel.restart();
  phone.silent = false;
  phone.acknowledge();
  await tick();
  expect(sent).toHaveLength(before);
  expect(closed).toEqual([Close.silent]);
});

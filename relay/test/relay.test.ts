import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  CLOSE_BROKEN,
  CLOSE_BUSY,
  CLOSE_MACHINE_LEFT,
  CLOSE_NO_MACHINE,
  CLOSE_REPLACED,
  MAX_PHONES,
  TYPE_CLOSE,
  TYPE_DATA,
  TYPE_OPEN,
  decodeFrame,
  encodeFrame,
} from "../src/frames";
import {
  b64url,
  closed,
  connect,
  connectClose,
  nextBinary,
  randomSecret,
  roomId,
  shutdownClients,
  socketStatus,
  wsUrl,
} from "./client";
import { startRelay } from "./relay";

let relay: Awaited<ReturnType<typeof startRelay>>;

beforeAll(async () => {
  relay = await startRelay();
});

afterAll(async () => {
  await relay?.stop();
});

afterEach(() => {
  shutdownClients();
});

function auth(secret: Uint8Array): Record<string, string> {
  return { Authorization: `Bearer ${b64url(secret)}` };
}

test("two phones do not see each other's records", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const phoneA = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const phoneB = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const openA = decodeFrame(await nextBinary(machine));
  const openB = decodeFrame(await nextBinary(machine));
  expect(openA?.type).toBe(TYPE_OPEN);
  expect(openB?.type).toBe(TYPE_OPEN);
  expect(openA?.connection).not.toBe(openB?.connection);

  phoneA.send(Uint8Array.of(1));
  phoneB.send(Uint8Array.of(2));
  const upA = decodeFrame(await nextBinary(machine));
  const upB = decodeFrame(await nextBinary(machine));
  expect(upA?.connection).toBe(openA?.connection);
  expect(upA?.payload).toEqual(Uint8Array.of(1));
  expect(upB?.connection).toBe(openB?.connection);
  expect(upB?.payload).toEqual(Uint8Array.of(2));

  machine.send(encodeFrame(TYPE_DATA, openB?.connection ?? 0, Uint8Array.of(9)));
  machine.send(encodeFrame(TYPE_DATA, openA?.connection ?? 0, Uint8Array.of(8)));
  expect(await nextBinary(phoneB)).toEqual(Uint8Array.of(9));
  expect(await nextBinary(phoneA)).toEqual(Uint8Array.of(8));
});

test("2000 records stay in order each way", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const phone = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const open = decodeFrame(await nextBinary(machine));
  expect(open?.type).toBe(TYPE_OPEN);
  const connection = open?.connection ?? 0;
  const total = 2000;

  const upward = collect(machine, total, (bytes) => {
    const frame = decodeFrame(bytes);
    if (frame === null || frame.type !== TYPE_DATA || frame.payload.byteLength !== 2) {
      throw new Error("bad upward frame");
    }
    return (frame.payload[0] << 8) | frame.payload[1];
  });
  for (let i = 0; i < total; i++) {
    phone.send(Uint8Array.of((i >> 8) & 0xff, i & 0xff));
  }
  expect(await upward).toEqual(sequence(total));

  const downward = collect(phone, total, (bytes) => {
    if (bytes.byteLength !== 2) {
      throw new Error("bad downward record");
    }
    return (bytes[0] << 8) | bytes[1];
  });
  for (let i = 0; i < total; i++) {
    machine.send(encodeFrame(TYPE_DATA, connection, Uint8Array.of((i >> 8) & 0xff, i & 0xff)));
  }
  expect(await downward).toEqual(sequence(total));
});

test("no machine is 4404 with an empty reason, then last-seen after it leaves", async () => {
  const fresh = await connectClose(wsUrl(relay.url, `/v1/phone/${"B".repeat(43)}`));
  expect(fresh.code).toBe(CLOSE_NO_MACHINE);
  expect(fresh.reason).toBe("");

  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const phone = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  await nextBinary(machine);
  const left = closed(phone);
  const before = Date.now();
  machine.close();
  expect((await left).code).toBe(CLOSE_MACHINE_LEFT);
  const again = await connectClose(wsUrl(relay.url, `/v1/phone/${room}`));
  const after = Date.now();
  expect(again.code).toBe(CLOSE_NO_MACHINE);
  expect(again.reason).toMatch(/^[0-9]+$/);
  const seen = Number(again.reason);
  expect(seen).toBeGreaterThanOrEqual(before);
  expect(seen).toBeLessThanOrEqual(after + 1000);
});

test("replacing the machine closes the old one with 4409 and phones with 4410", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const headers = auth(secret);
  const first = await connect(wsUrl(relay.url, "/v1/machine"), headers);
  const phone = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  await nextBinary(first);
  const oldEnd = closed(first);
  const phoneEnd = closed(phone);
  const second = await connect(wsUrl(relay.url, "/v1/machine"), headers);
  expect((await oldEnd).code).toBe(CLOSE_REPLACED);
  expect((await phoneEnd).code).toBe(CLOSE_MACHINE_LEFT);

  const next = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const open = decodeFrame(await nextBinary(second));
  expect(open?.type).toBe(TYPE_OPEN);
  next.send(Uint8Array.of(4, 5, 6));
  const up = decodeFrame(await nextBinary(second));
  expect(up?.type).toBe(TYPE_DATA);
  expect(up?.connection).toBe(open?.connection);
  expect(up?.payload).toEqual(Uint8Array.of(4, 5, 6));
  second.send(encodeFrame(TYPE_DATA, open?.connection ?? 0, Uint8Array.of(7)));
  expect(await nextBinary(next)).toEqual(Uint8Array.of(7));
});

test("the 17th phone is 4429 while the machine talks to the first 16", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const phones = [];
  for (let i = 0; i < MAX_PHONES; i++) {
    phones.push(await connect(wsUrl(relay.url, `/v1/phone/${room}`)));
    const open = decodeFrame(await nextBinary(machine));
    expect(open?.type).toBe(TYPE_OPEN);
    machine.send(encodeFrame(TYPE_DATA, open?.connection ?? 0, Uint8Array.of(1)));
    await nextBinary(phones[i]);
  }
  const extra = await connectClose(wsUrl(relay.url, `/v1/phone/${room}`));
  expect(extra.code).toBe(CLOSE_BUSY);
  phones[0].send(Uint8Array.of(3));
  const up = decodeFrame(await nextBinary(machine));
  expect(up?.type).toBe(TYPE_DATA);
  expect(up?.payload).toEqual(Uint8Array.of(3));
});

test("phones the machine never answered make way for new ones", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const phones = [];
  const connections: number[] = [];
  for (let i = 0; i < MAX_PHONES; i++) {
    phones.push(await connect(wsUrl(relay.url, `/v1/phone/${room}`)));
    connections.push(decodeFrame(await nextBinary(machine))?.connection ?? 0);
  }
  machine.send(encodeFrame(TYPE_DATA, connections[0], Uint8Array.of(1)));
  await nextBinary(phones[0]);
  const end = closed(phones[1]);
  await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  expect((await end).code).toBe(CLOSE_BUSY);
  const gone = decodeFrame(await nextBinary(machine));
  expect(gone).toMatchObject({ type: TYPE_CLOSE, connection: connections[1] });
  expect(decodeFrame(await nextBinary(machine))?.type).toBe(TYPE_OPEN);
});

test("a phone that gets too much loses only its own connection", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const busy = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const first = decodeFrame(await nextBinary(machine))?.connection ?? 0;
  const calm = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const second = decodeFrame(await nextBinary(machine))?.connection ?? 0;
  const end = closed(busy, 15_000);
  let over = false;
  void end.then(() => {
    over = true;
  });
  while (!over) {
    for (let i = 0; i < 500; i++) {
      machine.send(encodeFrame(TYPE_DATA, first, Uint8Array.of(9)));
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  expect((await end).code).toBe(CLOSE_BUSY);
  machine.send(encodeFrame(TYPE_DATA, second, Uint8Array.of(7)));
  expect(await nextBinary(calm)).toEqual(Uint8Array.of(7));
});

test("what was still on its way to a phone that left doesn't end the machine's connection", async () => {
  const secret = randomSecret();
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), auth(secret));
  const room = await roomId(secret);
  const leaving = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const first = decodeFrame(await nextBinary(machine))?.connection ?? 0;
  const calm = await connect(wsUrl(relay.url, `/v1/phone/${room}`));
  const second = decodeFrame(await nextBinary(machine))?.connection ?? 0;
  leaving.close();
  expect(decodeFrame(await nextBinary(machine))).toMatchObject({ type: TYPE_CLOSE, connection: first });
  // More than a machine may send to phones that were never there.
  for (let i = 0; i < 6_000; i++) {
    machine.send(encodeFrame(TYPE_DATA, first, Uint8Array.of(9)));
  }
  machine.send(encodeFrame(TYPE_DATA, second, Uint8Array.of(7)));
  expect(await nextBinary(calm)).toEqual(Uint8Array.of(7));
});

test("a missing or wrong join key is 401 and the right key connects", async () => {
  const keyed = await startRelay({ joinKey: "cabin-key" });
  try {
    const secret = randomSecret();
    const room = await roomId(secret);
    const machine = wsUrl(keyed.url, "/v1/machine");
    const headers = auth(secret);
    expect(await socketStatus(machine, { headers })).toBe(401);
    expect(await socketStatus(machine, { headers: { ...headers, "X-MonoCode-Join": "nope" } })).toBe(401);
    const ok = await connect(machine, { ...headers, "X-MonoCode-Join": "cabin-key" });
    const phone = await connect(wsUrl(keyed.url, `/v1/phone/${room}`));
    const open = decodeFrame(await nextBinary(ok));
    expect(open?.type).toBe(TYPE_OPEN);
    expect(phone.readyState).toBe(phone.OPEN);
    ok.close();
    phone.close();
  } finally {
    shutdownClients();
    await keyed.stop();
  }
});

test("an unset join key ignores X-MonoCode-Join", async () => {
  const secret = randomSecret();
  const machine = await connect(wsUrl(relay.url, "/v1/machine"), {
    ...auth(secret),
    "X-MonoCode-Join": "not-configured",
  });
  expect(machine.readyState).toBe(machine.OPEN);
});

test("Origin is 403, a bad room is 400, a plain GET is 426, anything else is 404", async () => {
  expect((await fetch(`${relay.url}/v1/health`, { headers: { Origin: "https://example.com" } })).status).toBe(403);
  expect(await socketStatus(wsUrl(relay.url, "/v1/machine"), { origin: "https://example.com" })).toBe(403);

  const secret = randomSecret();
  expect(await socketStatus(wsUrl(relay.url, "/v1/phone/short"))).toBe(400);
  expect(await socketStatus(wsUrl(relay.url, `/v1/phone/${"a".repeat(42)}+`))).toBe(400);
  expect(await socketStatus(wsUrl(relay.url, `/v1/phone/${"a".repeat(44)}`))).toBe(400);
  expect(await socketStatus(wsUrl(relay.url, "/v1/machine"))).toBe(400);
  const twisted = `${b64url(secret).slice(0, 42)}B`;
  expect(await socketStatus(wsUrl(relay.url, "/v1/machine"), { headers: { Authorization: `Bearer ${twisted}` } })).toBe(400);

  const room = await roomId(secret);
  expect((await fetch(`${relay.url}/v1/machine`)).status).toBe(426);
  expect((await fetch(`${relay.url}/v1/phone/${room}`)).status).toBe(426);

  expect((await fetch(`${relay.url}/nope`)).status).toBe(404);
  expect((await fetch(`${relay.url}/v1/phone`)).status).toBe(404);
  expect((await fetch(`${relay.url}/v1/machine/extra`)).status).toBe(404);
  expect((await fetch(`${relay.url}/v1/health`, { method: "POST" })).status).toBe(405);
  expect((await fetch(`${relay.url}/v1/machine`, { method: "PUT" })).status).toBe(405);
});

test("health reports protocol 1", async () => {
  const res = await fetch(`${relay.url}/v1/health`);
  expect(res.status).toBe(200);
  expect(await res.json()).toEqual({ ok: true, protocol: 1 });
});

test("the 61st connection attempt from one address is 429", async () => {
  const limited = await startRelay();
  try {
    const secret = randomSecret();
    const headers = auth(secret);
    const url = wsUrl(limited.url, "/v1/machine");
    const sockets = [];
    for (let i = 0; i < 60; i++) {
      sockets.push(await connect(url, headers));
    }
    expect(await socketStatus(url, { headers })).toBe(429);
    for (const socket of sockets) {
      socket.close();
    }
  } finally {
    shutdownClients();
    await limited.stop();
  }
});

function sequence(n: number): number[] {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push(i);
  }
  return out;
}

async function collect(ws: import("ws").default, total: number, read: (bytes: Uint8Array) => number): Promise<number[]> {
  const got: number[] = [];
  while (got.length < total) {
    got.push(read(await nextBinary(ws)));
  }
  return got;
}

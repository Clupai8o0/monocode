import { afterAll, afterEach, beforeAll, expect, test } from "vitest";
import {
  CLOSE_BROKEN,
  CLOSE_MACHINE_LEFT,
  CLOSE_TOO_LARGE,
  CLOSE_UNKNOWN_PHONE,
  MAX_FRAME_BYTES,
  MAX_RECORD_BYTES,
  TYPE_CLOSE,
  TYPE_DATA,
  TYPE_OPEN,
  closeCodeBytes,
  decodeFrame,
  encodeFrame,
} from "../src/frames";
import { b64url, closed, connect, connectClose, nextBinary, randomSecret, roomId, shutdownClients, wsUrl } from "./client";
import { startRelay } from "./relay";

const KNOWN_SECRET = Uint8Array.from({ length: 32 }, (_b, i) => i + 1);
const KNOWN_ROOM = "Ye65U_F8BWBUUqSLqFuOqjZ8NSwG30T982Dt_0uuwYI";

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

function machineUrl(secret: Uint8Array): string {
  return wsUrl(relay.url, "/v1/machine");
}

function phoneUrl(room: string): string {
  return wsUrl(relay.url, `/v1/phone/${room}`);
}

function auth(secret: Uint8Array): Record<string, string> {
  return { Authorization: `Bearer ${b64url(secret)}` };
}

async function pair(secret = randomSecret()): Promise<{
  secret: Uint8Array;
  room: string;
  machine: Awaited<ReturnType<typeof connect>>;
  phone: Awaited<ReturnType<typeof connect>>;
  connection: number;
}> {
  const room = await roomId(secret);
  const machine = await connect(machineUrl(secret), auth(secret));
  const phone = await connect(phoneUrl(room));
  const open = decodeFrame(await nextBinary(machine));
  if (open === null || open.type !== TYPE_OPEN || open.payload.byteLength !== 0) {
    throw new Error("machine did not get OPEN");
  }
  return { secret, room, machine, phone, connection: open.connection };
}

test("room id is sha-256 of the prefix and the raw secret", async () => {
  expect(b64url(KNOWN_SECRET)).toBe("AQIDBAUGBwgJCgsMDQ4PEBESExQVFhcYGRobHB0eHyA");
  expect(await roomId(KNOWN_SECRET)).toBe(KNOWN_ROOM);
});

test("encode and decode keep type, connection and payload", () => {
  const payload = Uint8Array.of(0, 255, 10);
  const frame = encodeFrame(TYPE_DATA, 0x01020304, payload);
  expect(frame.byteLength).toBe(8);
  expect([...frame.subarray(0, 5)]).toEqual([TYPE_DATA, 1, 2, 3, 4]);
  const decoded = decodeFrame(frame);
  expect(decoded).toEqual({ type: TYPE_DATA, connection: 0x01020304, payload });
  expect(decodeFrame(Uint8Array.of(1, 2, 3))).toBeNull();
});

test("records travel both ways with the bytes intact", async () => {
  const { machine, phone, connection } = await pair(KNOWN_SECRET);
  const toMachine = Uint8Array.of(0, 1, 255, 10, 13);
  phone.send(toMachine);
  const up = decodeFrame(await nextBinary(machine));
  expect(up?.type).toBe(TYPE_DATA);
  expect(up?.connection).toBe(connection);
  expect(up?.payload).toEqual(toMachine);

  const toPhone = Uint8Array.of(9, 0, 8, 255);
  machine.send(encodeFrame(TYPE_DATA, connection, toPhone));
  expect(await nextBinary(phone)).toEqual(toPhone);
});

test("OPEN and CLOSE frames use an empty payload", async () => {
  const secret = randomSecret();
  const room = await roomId(secret);
  const machine = await connect(machineUrl(secret), auth(secret));
  const phone = await connect(phoneUrl(room));
  const open = decodeFrame(await nextBinary(machine));
  expect(open?.type).toBe(TYPE_OPEN);
  expect(open?.payload.byteLength).toBe(0);
  const connection = open?.connection ?? 0;
  const gone = closed(phone);
  phone.close();
  await gone;
  const frame = decodeFrame(await nextBinary(machine));
  expect(frame?.type).toBe(TYPE_CLOSE);
  expect(frame?.connection).toBe(connection);
  expect(frame?.payload.byteLength).toBe(0);
  expect(machine.readyState).toBe(machine.OPEN);
});

test("a machine CLOSE code is the phone's close code", async () => {
  const { machine, phone, connection } = await pair();
  const end = closed(phone);
  machine.send(encodeFrame(TYPE_CLOSE, connection, closeCodeBytes(CLOSE_UNKNOWN_PHONE)));
  const result = await end;
  expect(result.code).toBe(CLOSE_UNKNOWN_PHONE);
  expect(result.reason).toBe("");
  const note = decodeFrame(await nextBinary(machine));
  expect(note?.type).toBe(TYPE_CLOSE);
  expect(note?.connection).toBe(connection);
  expect(note?.payload.byteLength).toBe(0);
});

test("a machine CLOSE outside 4000..4999 or the wrong length closes the machine", async () => {
  const low = await pair();
  const lowPhone = closed(low.phone);
  const lowMachine = closed(low.machine);
  low.machine.send(encodeFrame(TYPE_CLOSE, low.connection, closeCodeBytes(3999)));
  expect((await lowMachine).code).toBe(CLOSE_BROKEN);
  expect((await lowPhone).code).toBe(CLOSE_MACHINE_LEFT);

  const high = await pair();
  const highMachine = closed(high.machine);
  high.machine.send(encodeFrame(TYPE_CLOSE, high.connection, closeCodeBytes(5000)));
  expect((await highMachine).code).toBe(CLOSE_BROKEN);

  const empty = await pair();
  const emptyMachine = closed(empty.machine);
  empty.machine.send(encodeFrame(TYPE_CLOSE, empty.connection, new Uint8Array(0)));
  expect((await emptyMachine).code).toBe(CLOSE_BROKEN);
});

test("an empty record is 4400 and an oversized record is 4413", async () => {
  const empty = await pair();
  const emptyEnd = closed(empty.phone);
  empty.phone.send(new Uint8Array(0));
  expect((await emptyEnd).code).toBe(CLOSE_BROKEN);

  const big = await pair();
  const bigEnd = closed(big.phone);
  big.phone.send(new Uint8Array(MAX_RECORD_BYTES + 1));
  expect((await bigEnd).code).toBe(CLOSE_TOO_LARGE);

  const frame = await pair();
  const phoneEnd = closed(frame.phone);
  const machineEnd = closed(frame.machine);
  frame.machine.send(new Uint8Array(MAX_FRAME_BYTES + 1));
  expect((await machineEnd).code).toBe(CLOSE_TOO_LARGE);
  expect((await phoneEnd).code).toBe(CLOSE_MACHINE_LEFT);
});

test("a record of exactly 32800 bytes is forwarded", async () => {
  const { machine, phone, connection } = await pair();
  const payload = new Uint8Array(MAX_RECORD_BYTES);
  payload[0] = 1;
  payload[MAX_RECORD_BYTES - 1] = 2;
  phone.send(payload);
  const up = decodeFrame(await nextBinary(machine, 8000));
  expect(up?.type).toBe(TYPE_DATA);
  expect(up?.connection).toBe(connection);
  expect(up?.payload.byteLength).toBe(MAX_RECORD_BYTES);
  expect(up?.payload[0]).toBe(1);
  expect(up?.payload[MAX_RECORD_BYTES - 1]).toBe(2);

  machine.send(encodeFrame(TYPE_DATA, connection, payload));
  const down = await nextBinary(phone, 8000);
  expect(down.byteLength).toBe(MAX_RECORD_BYTES);
  expect(down[0]).toBe(1);
  expect(down[MAX_RECORD_BYTES - 1]).toBe(2);
});

test("a text frame is 4400", async () => {
  const phoneSide = await pair();
  const phoneEnd = closed(phoneSide.phone);
  phoneSide.phone.send("hello");
  expect((await phoneEnd).code).toBe(CLOSE_BROKEN);

  const machineSide = await pair();
  const machineEnd = closed(machineSide.machine);
  const otherEnd = closed(machineSide.phone);
  machineSide.machine.send("hello");
  expect((await machineEnd).code).toBe(CLOSE_BROKEN);
  expect((await otherEnd).code).toBe(CLOSE_MACHINE_LEFT);
});

test("a frame for an unknown connection is ignored", async () => {
  const { machine, phone, connection } = await pair();
  machine.send(encodeFrame(TYPE_DATA, 0, Uint8Array.of(1)));
  machine.send(encodeFrame(TYPE_CLOSE, 0xffffffff, closeCodeBytes(CLOSE_UNKNOWN_PHONE)));
  machine.send(encodeFrame(TYPE_DATA, connection, Uint8Array.of(2, 0, 255)));
  expect(await nextBinary(phone)).toEqual(Uint8Array.of(2, 0, 255));
  expect(machine.readyState).toBe(machine.OPEN);
  expect(phone.readyState).toBe(phone.OPEN);
});

test("a phone in a room that never had a machine gets 4404 and an empty reason", async () => {
  const end = await connectClose(phoneUrl("A".repeat(43)));
  expect(end.code).toBe(4404);
  expect(end.reason).toBe("");
});

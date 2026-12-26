/**
 * One phone's sealed connection, on the machine's side: the handshake, then
 * requests in and answers out (relay/PROTOCOL.md sections 5 and 6). It knows
 * nothing about sockets: `send` takes a record, `close` ends the connection.
 */
import type { HostRpc } from "../server";
import type { HostDevice, HostStore } from "../store";
import { answerHandshake, type HandshakeMode, type KeyPair, type Sealed } from "./noise";

export const RELAY_VERSION = 1;
export const Kind = {
  request: 1, requestEnd: 2, response: 3, responseEnd: 4, cancel: 5, ack: 6, bye: 7, ping: 8, pong: 9,
} as const;
export const Close = {
  badRecord: 4400, unknownPhone: 4401, badCode: 4403, silent: 4408, leaving: 4410, tooLarge: 4413, tooMany: 4429,
} as const;
export const PART_BYTES = 32_768;
export const WINDOW_BYTES = 256 * 1024;
export const ACK_BYTES = 64 * 1024;
const HEAD_BYTES = 5;
const MAX_OPEN = 32;
/** Requests the engine still works on, with the ones the phone gave up. */
const MAX_WORKING = 64;
const MAX_REQUEST = 8 * 1024 * 1024;
const MAX_HALF = 16 * 1024 * 1024;
const MAX_RESPONSE = 32 * 1024 * 1024;
/** All answers that wait for the phone together. */
const MAX_WAITING = 64 * 1024 * 1024;
const FIRST_MESSAGE_MS = 10_000;
const SILENT_MS = 90_000;
const MAX_NAME = 64;

export type ChannelOptions = {
  room: string;
  keys: KeyPair;
  machineName: string;
  store: HostStore;
  rpc: HostRpc;
  send(record: Buffer): void;
  close(code: number): void;
};

export function prologueOf(mode: HandshakeMode, room: string): Buffer {
  return Buffer.from(`monocode-relay/${RELAY_VERSION}\n${mode === "known" ? 1 : 2}\n${room}`);
}

/** Text to show in a list of devices: one line, nothing that hides or reorders. */
function plainName(value: unknown): string {
  const name = typeof value === "string" ? value.replace(/[\p{C}\p{Zl}\p{Zp}]/gu, "").trim() : "";
  return [...name].slice(0, MAX_NAME).join("") || "Phone";
}

/** Why a connection has to end, with the code the other side gets. */
class Ended extends Error {
  constructor(readonly code: number) {
    super(`Relay connection ended (${code})`);
  }
}

function failure(status: number, error: string): { status: number; body: string } {
  return { status, body: JSON.stringify({ error }) };
}

type Incoming = { parts: Buffer[]; size: number };
type Outgoing = { stream: number; body: Buffer; sent: number };

export class PhoneChannel {
  private device: HostDevice | undefined;
  private sealed: Sealed | undefined;
  /** Message 1 can be a replay; the first record that opens can't. */
  private proven = false;
  private ended = false;
  private timer: ReturnType<typeof setTimeout>;
  private lastStream = 0;
  private incoming = new Map<number, Incoming>();
  private half = 0;
  private running = new Map<number, AbortController>();
  private working = 0;
  private outgoing: Outgoing[] = [];
  private waiting = 0;
  private unacknowledged = 0;
  private received = 0;

  constructor(private readonly options: ChannelOptions) {
    this.timer = setTimeout(() => this.finish(Close.silent), FIRST_MESSAGE_MS);
  }

  /** The phone on the other end, once it has proven who it is. */
  get phone(): HostDevice | undefined {
    return this.proven && !this.ended ? this.device : undefined;
  }

  receive(record: Buffer): void {
    if (this.ended) return;
    try {
      if (this.sealed) {
        this.open(record);
      } else {
        this.handshake(record);
      }
    } catch (error) {
      this.finish(error instanceof Ended ? error.code : Close.badRecord);
    }
  }

  /** The connection is gone, or has to go: nothing more is sent. */
  end(): void {
    if (this.ended) return;
    this.ended = true;
    clearTimeout(this.timer);
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
    this.incoming.clear();
    this.outgoing = [];
    this.waiting = 0;
    if (this.proven) this.seen();
  }

  /** For the list of devices only: a full disk must not cost the connection. */
  private seen(): void {
    try {
      this.options.store.phoneSeen(this.device!.id);
    } catch {
      // The list shows an older time.
    }
  }

  /** Says why under the seal, so the phone can believe it, then closes. */
  bye(reason: "revoked" | "stopping"): void {
    if (this.ended) return;
    if (this.proven) this.record(Kind.bye, 0, Buffer.from(JSON.stringify({ reason })));
    this.finish(reason === "revoked" ? Close.unknownPhone : Close.leaving);
  }

  /** Ends the connection of a phone that was removed. */
  checkDevice(): void {
    if (!this.device || this.ended) return;
    try {
      if (this.options.store.phone({ id: this.device.id })) return;
    } catch {
      return; // Every request looks this up too, and refuses when it can't.
    }
    this.bye("revoked");
  }

  /** Drops what is still on its way to this phone. It connects again by itself. */
  restart(): void {
    this.finish(Close.silent);
  }

  private finish(code: number): void {
    if (this.ended) return;
    this.end();
    this.options.close(code);
  }

  private handshake(record: Buffer): void {
    if (record.length < 2 || record[0] !== RELAY_VERSION || (record[1] !== 1 && record[1] !== 2)) {
      throw new Ended(Close.badRecord);
    }
    const { store, machineName } = this.options;
    const message = record.subarray(2);
    const answer = record[1] === 1 ? this.greet(message) : this.tryCodes(message);
    this.sealed = this.hello(answer.reply, {
      environmentId: store.environmentId, name: machineName, device: answer.device.id,
    });
    this.device = answer.device;
    this.stayAlive();
  }

  /** Message 2, which ends the handshake. */
  private hello(reply: ReturnType<typeof answerHandshake>["reply"], payload: Record<string, string>): Sealed {
    const { message, sealed } = reply(Buffer.from(JSON.stringify(payload)));
    this.options.send(Buffer.concat([Buffer.from([RELAY_VERSION]), message]));
    return sealed;
  }

  private greet(message: Buffer) {
    const { room, keys, store } = this.options;
    const answer = answerHandshake({ mode: "known", prologue: prologueOf("known", room), local: keys }, message);
    const device = store.phone({ key: answer.phoneKey.toString("base64url") });
    if (!device) {
      // Under the seal, because the relay can make up a close code.
      this.hello(answer.reply, { refused: "revoked" });
      throw new Ended(Close.unknownPhone);
    }
    return { ...answer, device };
  }

  private tryCodes(message: Buffer) {
    const { room, keys, store } = this.options;
    for (const code of store.phoneCodes()) {
      let answer: ReturnType<typeof answerHandshake>;
      try {
        answer = answerHandshake({
          mode: "code", prologue: prologueOf("code", room), local: keys, psk: Buffer.from(code, "base64url"),
        }, message);
      } catch {
        continue; // Made with another code.
      }
      const { name } = JSON.parse(answer.payload.toString("utf8")) as { name?: unknown };
      const device = store.usePhoneCode(code, answer.phoneKey.toString("base64url"), plainName(name));
      if (!device) break;
      return { ...answer, device };
    }
    throw new Ended(Close.badCode);
  }

  private stayAlive(): void {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.finish(Close.silent), SILENT_MS);
  }

  private open(record: Buffer): void {
    const plain = this.sealed!.open(record);
    if (plain.length < HEAD_BYTES || plain.length > HEAD_BYTES + PART_BYTES) throw new Ended(Close.badRecord);
    if (!this.proven) {
      this.proven = true;
      this.seen();
    }
    this.stayAlive();
    const kind = plain[0];
    const stream = plain.readUInt32BE(1);
    const payload = plain.subarray(HEAD_BYTES);
    if (kind === Kind.request || kind === Kind.requestEnd) {
      this.request(stream, payload, kind === Kind.requestEnd);
    } else if (kind === Kind.cancel) {
      this.forget(stream);
    } else if (kind === Kind.ping && stream === 0 && payload.length === 0) {
      this.record(Kind.pong, 0, payload);
    } else if (kind === Kind.ack && stream === 0 && payload.length === 4) {
      const bytes = payload.readUInt32BE(0);
      if (bytes > this.unacknowledged) throw new Ended(Close.badRecord);
      this.unacknowledged -= bytes;
      this.pump();
    } else {
      throw new Ended(Close.badRecord);
    }
  }

  private request(stream: number, payload: Buffer, last: boolean): void {
    let request = this.incoming.get(stream);
    if (!request) {
      if (stream <= this.lastStream) throw new Ended(Close.badRecord);
      this.lastStream = stream;
      if (this.incoming.size + this.running.size + this.outgoing.length >= MAX_OPEN) throw new Ended(Close.tooMany);
      request = { parts: [], size: 0 };
      this.incoming.set(stream, request);
    }
    const offset = request.size % PART_BYTES;
    request.size += payload.length;
    this.half += payload.length;
    if (request.size > MAX_REQUEST || this.half > MAX_HALF) throw new Ended(Close.tooLarge);
    // Even one-byte parts should take only one buffer per 32 KiB.
    if (!offset && (last || payload.length === PART_BYTES)) {
      request.parts.push(payload);
    } else if (payload.length) {
      const copied = offset ? payload.copy(request.parts.at(-1)!, offset) : 0;
      if (copied < payload.length) {
        const part = Buffer.alloc(PART_BYTES);
        payload.copy(part, 0, copied);
        request.parts.push(part);
      }
    }
    this.received += payload.length;
    if (this.received >= ACK_BYTES) {
      const bytes = Buffer.alloc(4);
      bytes.writeUInt32BE(this.received);
      this.received = 0;
      this.record(Kind.ack, 0, bytes);
    }
    if (!last) return;
    this.incoming.delete(stream);
    this.half -= request.size;
    void this.answer(stream, Buffer.concat(request.parts, request.size));
  }

  private async answer(stream: number, body: Buffer): Promise<void> {
    const controller = new AbortController();
    this.running.set(stream, controller);
    this.working++;
    let answer = await this.ask(body, controller.signal);
    this.working--;
    // Cancelled, or the connection ended.
    if (this.running.get(stream) !== controller) return;
    this.running.delete(stream);
    const size = Buffer.byteLength(answer.body);
    if (size > MAX_RESPONSE - 2) {
      answer = failure(500, "This answer is too large to send to a phone");
    } else if (this.waiting + size > MAX_WAITING) {
      answer = failure(503, "Too much is on its way to this phone. Try again");
    }
    const head = Buffer.alloc(2);
    head.writeUInt16BE(answer.status);
    const whole = Buffer.concat([head, Buffer.from(answer.body)]);
    this.outgoing.push({ stream, body: whole, sent: 0 });
    this.waiting += whole.length;
    this.pump();
  }

  private async ask(body: Buffer, signal: AbortSignal): Promise<{ status: number; body: string }> {
    // A request that was given up can run on for a while, so those count too.
    if (this.working > MAX_WORKING) return failure(503, "The computer is busy. Try again");
    const { id } = this.device!;
    const { store, rpc } = this.options;
    try {
      const input: unknown = JSON.parse(body.toString("utf8"));
      if (input && typeof input === "object" && !Array.isArray(input)) {
        return await rpc(input as Record<string, unknown>, { device: () => store.phone({ id }) }, signal);
      }
    } catch {
      // Not JSON, or the store can't be read.
    }
    return failure(400, "Invalid request");
  }

  private forget(stream: number): void {
    const half = this.incoming.get(stream);
    if (half) {
      this.half -= half.size;
      this.incoming.delete(stream);
    }
    this.running.get(stream)?.abort();
    this.running.delete(stream);
    const gone = this.outgoing.find((response) => response.stream === stream);
    if (gone) {
      this.waiting -= gone.body.length - gone.sent;
      this.outgoing = this.outgoing.filter((response) => response !== gone);
    }
  }

  /** Sends what the window allows, one part of each answer in turn, so a short
   * answer never waits for a long one to finish. */
  private pump(): void {
    while (!this.ended) {
      const next = this.outgoing[0];
      if (!next) return;
      const part = next.body.subarray(next.sent, next.sent + PART_BYTES);
      if (this.unacknowledged + part.length > WINDOW_BYTES) return;
      this.outgoing.shift();
      this.unacknowledged += part.length;
      this.waiting -= part.length;
      next.sent += part.length;
      const last = next.sent >= next.body.length;
      if (!last) this.outgoing.push(next);
      this.record(last ? Kind.responseEnd : Kind.response, next.stream, part);
    }
  }

  private record(kind: number, stream: number, payload: Buffer): void {
    const head = Buffer.alloc(HEAD_BYTES);
    head[0] = kind;
    head.writeUInt32BE(stream, 1);
    this.options.send(this.sealed!.seal(Buffer.concat([head, payload])));
  }
}

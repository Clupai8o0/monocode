import { DurableObject } from "cloudflare:workers";
import {
  CLOSE_BROKEN,
  CLOSE_BUSY,
  CLOSE_CODE_MAX,
  CLOSE_CODE_MIN,
  CLOSE_MACHINE_LEFT,
  CLOSE_NO_MACHINE,
  CLOSE_NORMAL,
  CLOSE_REPLACED,
  CLOSE_TOO_LARGE,
  MAX_FRAME_BYTES,
  MAX_PHONES,
  MAX_RECORD_BYTES,
  TYPE_CLOSE,
  TYPE_DATA,
  TYPE_OPEN,
  decodeFrame,
  encodeFrame,
} from "./frames";

export interface Env {
  ROOMS: DurableObjectNamespace<Room>;
  CONNECTS: RateLimit;
  // Secret. Unset or empty means machines are not asked for a join key.
  JOIN_KEY?: string;
}

const BURST = 4000;
const PER_SECOND = 400;
const LEFT_MS = 10_000;
const MAX_LEFT = 256;
const EMPTY = new Uint8Array(0);
const LAST_SEEN = "lastSeen";

type Bucket = { tokens: number; at: number };

type MachineAtt = {
  role: "machine";
  next: number;
  generation: number;
  replaced: boolean;
  handled: boolean;
};

type PhoneAtt = {
  role: "phone";
  connection: number;
  joined: boolean;
  handled: boolean;
  // The machine sent it something, which it only does for a phone it knows.
  answered: boolean;
};

type Att = MachineAtt | PhoneAtt;

export class Room extends DurableObject<Env> {
  // Lost on hibernation. That only lets a socket burst again, which is fine.
  private readonly sent = new WeakMap<WebSocket, Bucket>();
  // What the machine sends counts for the phone it is for, so a busy phone only loses its own connection.
  private readonly received = new WeakMap<WebSocket, Bucket>();
  // When each phone left. What was still on its way to it then doesn't count against the machine.
  private readonly left = new Map<number, number>();

  fetch(request: Request): Response {
    const path = new URL(request.url).pathname;
    if (path !== "/machine" && path !== "/phone") {
      return new Response("not found", { status: 404 });
    }
    if (request.headers.get("Upgrade")?.toLowerCase() !== "websocket") {
      return new Response("upgrade required", { status: 426 });
    }
    const pair = new WebSocketPair();
    const client = pair[0];
    const server = pair[1];
    if (path === "/machine") {
      this.joinMachine(server);
    } else {
      this.joinPhone(server);
    }
    return new Response(null, { status: 101, webSocket: client });
  }

  webSocketMessage(ws: WebSocket, message: string | ArrayBuffer): void {
    if (ws.readyState !== WebSocket.OPEN) {
      return;
    }
    const att = readAtt(ws);
    if (att === null) {
      closeSocket(ws, CLOSE_BROKEN);
      return;
    }
    if (att.handled || (att.role === "machine" && att.replaced)) {
      return;
    }
    if (att.role === "machine") {
      this.onMachine(ws, message);
      return;
    }
    if (!allow(this.sent, ws)) {
      closeSocket(ws, CLOSE_BUSY);
      return;
    }
    this.onPhone(ws, att, message);
  }

  webSocketClose(ws: WebSocket): void {
    this.gone(ws, CLOSE_NORMAL);
  }

  webSocketError(ws: WebSocket): void {
    this.gone(ws, CLOSE_BROKEN);
  }

  // The other side has to hear it however the socket went, also when it died without a close.
  private gone(ws: WebSocket, code: number): void {
    const att = readAtt(ws);
    if (att === null || att.handled) {
      closeSocket(ws, code);
      return;
    }
    if (att.role === "machine") {
      this.dropMachine(ws, code);
      return;
    }
    this.forgetPhone(ws, code);
  }

  private joinMachine(server: WebSocket): void {
    const generation = this.nextGeneration();
    this.retireMachine();
    server.serializeAttachment({
      role: "machine",
      next: 1,
      generation,
      replaced: false,
      handled: false,
    } satisfies MachineAtt);
    this.ctx.acceptWebSocket(server, ["machine"]);
  }

  private joinPhone(server: WebSocket): void {
    const machine = this.machine();
    if (machine === null) {
      const last = readLastSeen(this.ctx);
      this.rejectPhone(server, CLOSE_NO_MACHINE, last === null ? "" : String(last));
      return;
    }
    if (!this.makePlace()) {
      this.rejectPhone(server, CLOSE_BUSY, "");
      return;
    }
    const att = readAtt(machine);
    if (att === null || att.role !== "machine") {
      this.rejectPhone(server, CLOSE_NO_MACHINE, "");
      return;
    }
    const connection = this.allocate(machine, att);
    this.left.delete(connection);
    server.serializeAttachment({
      role: "phone",
      connection,
      joined: true,
      handled: false,
      answered: false,
    } satisfies PhoneAtt);
    this.ctx.acceptWebSocket(server, ["phone", String(connection)]);
    if (!send(machine, encodeFrame(TYPE_OPEN, connection, EMPTY))) {
      this.markPhone(server, true);
      closeSocket(server, CLOSE_MACHINE_LEFT);
      this.dropMachine(machine, CLOSE_BROKEN);
    }
  }

  private onMachine(ws: WebSocket, message: string | ArrayBuffer): void {
    if (typeof message === "string") {
      this.dropMachine(ws, CLOSE_BROKEN);
      return;
    }
    const bytes = new Uint8Array(message);
    if (bytes.byteLength > MAX_FRAME_BYTES) {
      this.dropMachine(ws, CLOSE_TOO_LARGE);
      return;
    }
    const frame = decodeFrame(bytes);
    if (frame === null || frame.type === TYPE_OPEN) {
      this.dropMachine(ws, CLOSE_BROKEN);
      return;
    }
    if (frame.type === TYPE_DATA && (frame.payload.byteLength < 1 || frame.payload.byteLength > MAX_RECORD_BYTES)) {
      this.dropMachine(ws, CLOSE_BROKEN);
      return;
    }
    const phone = this.findPhone(frame.connection);
    if (phone === null && frame.type === TYPE_DATA && this.justLeft(frame.connection)) {
      return;
    }
    if (phone === null || frame.type === TYPE_CLOSE) {
      if (!allow(this.sent, ws)) {
        this.dropMachine(ws, CLOSE_BUSY);
        return;
      }
    }
    if (frame.type === TYPE_DATA) {
      if (phone === null) {
        return;
      }
      if (!allow(this.received, phone)) {
        this.forgetPhone(phone, CLOSE_BUSY);
        return;
      }
      const att = readAtt(phone);
      if (att !== null && att.role === "phone" && !att.answered) {
        phone.serializeAttachment({ ...att, answered: true });
      }
      if (!send(phone, frame.payload)) {
        this.forgetPhone(phone, CLOSE_BROKEN);
      }
      return;
    }
    if (frame.type === TYPE_CLOSE) {
      if (frame.payload.byteLength !== 2) {
        this.dropMachine(ws, CLOSE_BROKEN);
        return;
      }
      const code = (frame.payload[0] << 8) | frame.payload[1];
      if (code < CLOSE_CODE_MIN || code > CLOSE_CODE_MAX) {
        this.dropMachine(ws, CLOSE_BROKEN);
        return;
      }
      if (phone !== null) {
        closeSocket(phone, code);
      }
      return;
    }
    this.dropMachine(ws, CLOSE_BROKEN);
  }

  private onPhone(ws: WebSocket, att: PhoneAtt, message: string | ArrayBuffer): void {
    if (!att.joined) {
      closeSocket(ws, CLOSE_BROKEN);
      return;
    }
    if (typeof message === "string") {
      closeSocket(ws, CLOSE_BROKEN);
      return;
    }
    const bytes = new Uint8Array(message);
    if (bytes.byteLength > MAX_RECORD_BYTES) {
      closeSocket(ws, CLOSE_TOO_LARGE);
      return;
    }
    if (bytes.byteLength < 1) {
      closeSocket(ws, CLOSE_BROKEN);
      return;
    }
    const machine = this.machine();
    if (machine === null) {
      this.markPhone(ws, true);
      closeSocket(ws, CLOSE_MACHINE_LEFT);
      return;
    }
    if (!send(machine, encodeFrame(TYPE_DATA, att.connection, bytes))) {
      this.dropMachine(machine, CLOSE_BROKEN);
    }
  }

  // Close the previous machine and its phones before the caller accepts the new socket.
  private retireMachine(): void {
    for (const ws of this.ctx.getWebSockets("machine")) {
      const att = readAtt(ws);
      if (att !== null && att.role === "machine") {
        ws.serializeAttachment({ ...att, replaced: true, handled: true });
      }
      closeSocket(ws, CLOSE_REPLACED);
    }
    this.closePhones(CLOSE_MACHINE_LEFT);
  }

  private dropMachine(ws: WebSocket, code: number): void {
    const att = readAtt(ws);
    if (att === null || att.role !== "machine" || att.replaced || att.handled) {
      closeSocket(ws, code);
      return;
    }
    ws.serializeAttachment({ ...att, handled: true });
    this.closePhones(CLOSE_MACHINE_LEFT);
    writeLastSeen(this.ctx, Date.now());
    closeSocket(ws, code);
  }

  private closePhones(code: number): void {
    for (const ws of this.ctx.getWebSockets("phone")) {
      if (ws.readyState !== WebSocket.OPEN && ws.readyState !== WebSocket.CLOSING) {
        continue;
      }
      const att = readAtt(ws);
      if (att === null || att.role !== "phone" || !att.joined || att.handled) {
        continue;
      }
      ws.serializeAttachment({ ...att, handled: true });
      if (ws.readyState === WebSocket.OPEN) {
        closeSocket(ws, code);
      }
    }
  }

  private rejectPhone(server: WebSocket, code: number, reason: string): void {
    server.serializeAttachment({
      role: "phone",
      connection: 0,
      joined: false,
      handled: true,
      answered: false,
    } satisfies PhoneAtt);
    this.ctx.acceptWebSocket(server);
    closeSocket(server, code, reason);
  }

  private allocate(machine: WebSocket, att: MachineAtt): number {
    const used = new Set<number>();
    for (const ws of this.ctx.getWebSockets("phone")) {
      if (ws.readyState === WebSocket.CLOSED) {
        continue;
      }
      const phone = readAtt(ws);
      if (phone !== null && phone.role === "phone" && phone.joined && phone.connection > 0) {
        used.add(phone.connection);
      }
    }
    let n = att.next;
    if (!Number.isInteger(n) || n < 1 || n > 0xffffffff) {
      n = 1;
    }
    let spins = 0;
    while (used.has(n) && spins < MAX_PHONES + 2) {
      n = n === 0xffffffff ? 1 : n + 1;
      spins += 1;
    }
    const next = n === 0xffffffff ? 1 : n + 1;
    machine.serializeAttachment({ ...att, next });
    return n;
  }

  private nextGeneration(): number {
    let max = 0;
    for (const ws of this.ctx.getWebSockets("machine")) {
      const att = readAtt(ws);
      if (att !== null && att.role === "machine" && att.generation > max) {
        max = att.generation;
      }
    }
    return max + 1;
  }

  private machine(): WebSocket | null {
    let best: WebSocket | null = null;
    let generation = -1;
    for (const ws of this.ctx.getWebSockets("machine")) {
      if (ws.readyState !== WebSocket.OPEN) {
        continue;
      }
      const att = readAtt(ws);
      if (att === null || att.role !== "machine" || att.replaced || att.handled) {
        continue;
      }
      if (att.generation >= generation) {
        best = ws;
        generation = att.generation;
      }
    }
    return best;
  }

  private findPhone(connection: number): WebSocket | null {
    for (const ws of this.ctx.getWebSockets(String(connection))) {
      if (!this.livePhone(ws, connection)) {
        continue;
      }
      return ws;
    }
    return null;
  }

  // False when the room is full. A phone the machine never answered gives its place to the next one, oldest first:
  // anybody who has seen the room's name can open sockets here.
  private makePlace(): boolean {
    let count = 0;
    let idle: WebSocket | null = null;
    let oldest = Infinity;
    for (const ws of this.ctx.getWebSockets("phone")) {
      if (!this.livePhone(ws)) {
        continue;
      }
      count += 1;
      const att = readAtt(ws);
      if (att !== null && att.role === "phone" && !att.answered && att.connection < oldest) {
        idle = ws;
        oldest = att.connection;
      }
    }
    if (count < MAX_PHONES) {
      return true;
    }
    if (idle === null) {
      return false;
    }
    this.forgetPhone(idle, CLOSE_BUSY);
    return true;
  }

  private livePhone(ws: WebSocket, connection?: number): boolean {
    if (ws.readyState !== WebSocket.OPEN) {
      return false;
    }
    const att = readAtt(ws);
    if (att === null || att.role !== "phone" || !att.joined || att.handled) {
      return false;
    }
    if (connection !== undefined && att.connection !== connection) {
      return false;
    }
    return true;
  }

  private forgetPhone(ws: WebSocket, code: number): void {
    const att = readAtt(ws);
    if (att !== null && att.role === "phone" && !att.handled) {
      ws.serializeAttachment({ ...att, handled: true });
    }
    closeSocket(ws, code);
    const machine = this.machine();
    if (machine === null || att === null || att.role !== "phone" || !att.joined) {
      return;
    }
    this.left.delete(att.connection);
    this.left.set(att.connection, Date.now());
    if (this.left.size > MAX_LEFT) {
      this.left.delete(this.left.keys().next().value as number);
    }
    if (!send(machine, encodeFrame(TYPE_CLOSE, att.connection, EMPTY))) {
      this.dropMachine(machine, CLOSE_BROKEN);
    }
  }

  private justLeft(connection: number): boolean {
    const at = this.left.get(connection);
    return at !== undefined && Date.now() - at < LEFT_MS;
  }

  private markPhone(ws: WebSocket, handled: boolean): void {
    const att = readAtt(ws);
    if (att !== null && att.role === "phone") {
      ws.serializeAttachment({ ...att, handled });
    }
  }
}

function allow(buckets: WeakMap<WebSocket, Bucket>, ws: WebSocket): boolean {
  const now = Date.now();
  let bucket = buckets.get(ws);
  if (bucket === undefined) {
    bucket = { tokens: BURST, at: now };
    buckets.set(ws, bucket);
  } else if (now > bucket.at) {
    const added = ((now - bucket.at) * PER_SECOND) / 1000;
    bucket.tokens = Math.min(BURST, bucket.tokens + added);
    bucket.at = now;
  }
  if (bucket.tokens < 1) {
    return false;
  }
  bucket.tokens -= 1;
  return true;
}

function readAtt(ws: WebSocket): Att | null {
  let value: unknown;
  try {
    value = ws.deserializeAttachment();
  } catch {
    return null;
  }
  if (value === null || typeof value !== "object") {
    return null;
  }
  const rec = value as Record<string, unknown>;
  if (rec.role === "machine" && typeof rec.next === "number" && typeof rec.generation === "number") {
    return {
      role: "machine",
      next: rec.next,
      generation: rec.generation,
      replaced: rec.replaced === true,
      handled: rec.handled === true,
    };
  }
  if (rec.role === "phone" && typeof rec.connection === "number") {
    return {
      role: "phone",
      connection: rec.connection,
      joined: rec.joined === true,
      handled: rec.handled === true,
      answered: rec.answered === true,
    };
  }
  return null;
}

function readLastSeen(ctx: DurableObjectState): number | null {
  try {
    const value = ctx.storage.kv.get(LAST_SEEN);
    if (typeof value === "number" && Number.isSafeInteger(value) && value >= 0) {
      return value;
    }
    return null;
  } catch {
    return null;
  }
}

function writeLastSeen(ctx: DurableObjectState, ms: number): void {
  ctx.storage.kv.put(LAST_SEEN, ms);
}

function send(ws: WebSocket, data: Uint8Array): boolean {
  if (ws.readyState !== WebSocket.OPEN) {
    return false;
  }
  try {
    ws.send(data);
    return true;
  } catch {
    return false;
  }
}

function closeSocket(ws: WebSocket, code: number, reason = ""): void {
  try {
    ws.close(code, reason);
  } catch (err) {
    const message = err instanceof Error ? err.message : "close failed";
    throw new Error(`close ${code}: ${message}`);
  }
}

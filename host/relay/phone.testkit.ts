/** A phone for tests: the other end of a PhoneChannel, without a socket. */
import { ACK_BYTES, Kind, PART_BYTES, prologueOf, WINDOW_BYTES } from "./channel";
import { newKeyPair, startHandshake, type KeyPair, type Sealed } from "./noise";

type Answer = { status: number; result?: any; error?: string; bytes: number };

export class TestPhone {
  readonly keys: KeyPair;
  readonly ready: Promise<{ environmentId: string; name: string; device: string }>;
  bye: string | undefined;
  /** Why the machine turned this phone away, from its message 2. */
  refused: string | undefined;
  /** Kinds and streams in the order they came. */
  readonly seen: [kind: number, stream: number][] = [];
  /** Set to stop acknowledging, like a phone on a stuck connection. */
  silent = false;
  sealed: Sealed | undefined;
  private greeted!: (value: { environmentId: string; name: string; device: string }) => void;
  private environmentId = "";
  private started: ReturnType<typeof startHandshake> | undefined;
  private stream = 0;
  private waiting = new Map<number, { parts: Buffer[]; done: (answer: Answer) => void }>();
  private received = 0;
  private unacknowledged = 0;
  private queue: (() => boolean)[] = [];

  constructor(private readonly options: {
    room: string; machineKey: Buffer; send(record: Buffer): void; keys?: KeyPair; code?: string; name?: string;
  }) {
    this.keys = options.keys ?? newKeyPair();
    this.ready = new Promise((resolve) => {
      this.greeted = resolve;
    });
  }

  start(): Buffer {
    const { room, machineKey, code, name = "Test phone", send } = this.options;
    const mode = code ? "code" : "known";
    this.started = startHandshake(
      { mode, prologue: prologueOf(mode, room), local: this.keys, psk: code ? Buffer.from(code, "base64url") : undefined },
      machineKey, Buffer.from(JSON.stringify(code ? { name } : {})));
    const record = Buffer.concat([Buffer.from([1, code ? 2 : 1]), this.started.message]);
    send(record);
    return record;
  }

  receive(record: Buffer): void {
    if (!this.sealed) {
      const { payload, sealed } = this.started!.finish(record.subarray(1));
      const hello = JSON.parse(payload.toString()) as {
        environmentId: string; name: string; device: string; refused?: string;
      };
      if (hello.refused) {
        this.refused = hello.refused;
        return;
      }
      this.sealed = sealed;
      this.environmentId = hello.environmentId;
      this.greeted(hello);
      return;
    }
    const plain = this.sealed.open(record);
    const kind = plain[0];
    const stream = plain.readUInt32BE(1);
    const payload = plain.subarray(5);
    this.seen.push([kind, stream]);
    if (kind === Kind.bye) this.bye = (JSON.parse(payload.toString()) as { reason: string }).reason;
    if (kind === Kind.ack) {
      this.unacknowledged -= payload.readUInt32BE(0);
      this.flush();
    }
    if (kind !== Kind.response && kind !== Kind.responseEnd) return;
    this.part(stream, payload, kind === Kind.responseEnd);
    this.received += payload.length;
    if (this.received >= ACK_BYTES && !this.silent) this.acknowledge();
  }

  private part(stream: number, payload: Buffer, last: boolean): void {
    const answer = this.waiting.get(stream);
    if (!answer) return;
    answer.parts.push(payload);
    if (!last) return;
    this.waiting.delete(stream);
    const whole = Buffer.concat(answer.parts);
    answer.done({ status: whole.readUInt16BE(0), ...JSON.parse(whole.subarray(2).toString()), bytes: whole.length });
  }

  acknowledge(): void {
    const bytes = Buffer.alloc(4);
    bytes.writeUInt32BE(this.received);
    this.received = 0;
    this.record(Kind.ack, 0, bytes);
  }

  call(method: string, params: unknown = {}): Promise<Answer> {
    return this.send({ version: 1, environmentId: this.environmentId, method, params }).answer;
  }

  send(input: unknown): { stream: number; answer: Promise<Answer>; cancel(): void } {
    const stream = ++this.stream;
    const body = Buffer.from(typeof input === "string" ? input : JSON.stringify(input));
    const answer = new Promise<Answer>((done) => this.waiting.set(stream, { parts: [], done }));
    for (let at = 0; at === 0 || at < body.length; at += PART_BYTES) {
      const part = body.subarray(at, at + PART_BYTES);
      this.queue.push(() => {
        if (this.unacknowledged + part.length > WINDOW_BYTES) return false;
        this.unacknowledged += part.length;
        this.record(at + PART_BYTES >= body.length ? Kind.requestEnd : Kind.request, stream, part);
        return true;
      });
    }
    this.flush();
    return {
      stream, answer, cancel: () => {
        this.waiting.delete(stream);
        this.record(Kind.cancel, stream, Buffer.alloc(0));
      },
    };
  }

  record(kind: number, stream: number, payload: Buffer): void {
    const head = Buffer.alloc(5);
    head[0] = kind;
    head.writeUInt32BE(stream, 1);
    this.options.send(this.sealed!.seal(Buffer.concat([head, payload])));
  }

  private flush(): void {
    for (let next = this.queue.shift(); next; next = this.queue.shift()) {
      if (next()) continue;
      this.queue.unshift(next);
      return;
    }
  }
}

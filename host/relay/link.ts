/**
 * This machine's own connection out to the relay, kept up for as long as the
 * engine runs (relay/PROTOCOL.md sections 3 and 4). Phones arrive over it.
 */
import WebSocket from "ws";
import type { HostRpc } from "../server";
import type { HostStore, PhoneRight } from "../store";
import { PhoneChannel } from "./channel";
import { codeLink, keysOf, readRelayConfig, roomOf, type RelayConfig } from "./config";
import { PhoneOffers } from "./offers";

const Frame = { open: 1, data: 2, close: 3 } as const;
const HEAD_BYTES = 5;
const MAX_FRAME = HEAD_BYTES + 32_800;
/** The relay allows 16. More means it is not following the protocol. */
const MAX_PHONES = 64;
const TICK_MS = 5_000;
const PING_EVERY_MS = 25_000;
const PONG_WITHIN_MS = 10_000;
const FIRST_RETRY_MS = 1_000;
const LAST_RETRY_MS = 30_000;
/** For answers that trying again at once can't change. */
const SLOW_RETRY_MS = 60_000;
/** A relay that lets this machine in and drops it again gets the same waits as
 * one that can't be reached; staying up this long starts them over. */
const STEADY_MS = 60_000;

export type RelayStatus = {
  state: "off" | "connecting" | "connected";
  relay?: string;
  name?: string;
  room?: string;
  /** The relay asks for a join key, and this machine has one. */
  join?: true;
  /** Why it is not connected, after a try that failed. */
  error?: string;
  /** Ids of the phones connected now. */
  phones: string[];
};

export class RelayLink {
  readonly offers: PhoneOffers;
  private socket: WebSocket | undefined;
  private channels = new Map<number, PhoneChannel>();
  private retry: ReturnType<typeof setTimeout> | undefined;
  private wait = FIRST_RETRY_MS;
  private openedAt = 0;
  private ticker: ReturnType<typeof setInterval> | undefined;
  private lastTick = 0;
  private lastPing = 0;
  private lastHeard = 0;
  private error: string | undefined;
  private config: RelayConfig | undefined;

  constructor(private readonly store: HostStore, private readonly rpc: HostRpc) {
    this.offers = new PhoneOffers(store);
  }

  /** Follows relay.json. Without a change it only stops waiting for the next try. */
  reload(): void {
    let config: RelayConfig | undefined;
    try {
      config = readRelayConfig(this.store.directory);
    } catch (error) {
      this.stop();
      this.error = error instanceof Error ? error.message : String(error);
      return;
    }
    if (JSON.stringify(config) === JSON.stringify(this.config)) {
      if (this.ticker && !this.socket) {
        clearTimeout(this.retry);
        this.connect();
      }
      return;
    }
    this.stop();
    this.config = config;
    if (!config || config.off) return;
    this.lastTick = Date.now();
    this.ticker = setInterval(() => this.tick(), TICK_MS);
    this.ticker.unref();
    this.connect();
  }

  stop(): void {
    clearInterval(this.ticker);
    this.ticker = undefined;
    clearTimeout(this.retry);
    for (const channel of this.channels.values()) channel.bye("stopping");
    const socket = this.socket;
    this.drop();
    socket?.close(1000);
    this.config = undefined;
    this.error = undefined;
    this.wait = FIRST_RETRY_MS;
  }

  status(): RelayStatus {
    const { config } = this;
    return {
      state: !config || config.off ? "off" : this.socket?.readyState === WebSocket.OPEN ? "connected" : "connecting",
      ...(config ? { relay: config.relay, name: config.name, room: roomOf(config.roomSecret) } : {}),
      ...(config?.join ? { join: true as const } : {}),
      ...(this.error ? { error: this.error } : {}),
      phones: [...this.channels.values()].flatMap((channel) => channel.phone?.id ?? []),
    };
  }

  /** For a phone that may see less from now on: an answer that still waits for it is not sent any more. */
  restart(phone: string): void {
    for (const channel of [...this.channels.values()]) if (channel.phone?.id === phone) channel.restart();
  }

  /** A new code for one phone, as the link its QR holds. */
  code(rights: readonly PhoneRight[]): { link: string; secret: string; expiresAt: number; lasts: number } {
    this.reload();
    if (!this.config || this.config.off) throw new Error(this.error ?? "Phones are switched off on this machine");
    const code = this.store.addPhoneCode(rights);
    return { ...code, link: codeLink(this.config, code.secret) };
  }

  private connect(): void {
    const config = this.config!;
    const options = {
      headers: {
        Authorization: `Bearer ${config.roomSecret}`,
        ...(config.join ? { "X-MonoCode-Join": config.join } : {}),
      },
      handshakeTimeout: 10_000,
      maxPayload: MAX_FRAME,
      perMessageDeflate: false,
      // The relay said goodbye; don't wait half a minute for it to hang up too.
      closeTimeout: 1_000,
    };
    const socket = new WebSocket(`${config.relay.replace(/^http/, "ws")}/v1/machine`, options);
    this.socket = socket;
    const own = (run: () => void) => () => {
      if (this.socket === socket) run();
    };
    socket.on("open", own(() => {
      this.error = undefined;
      this.openedAt = this.lastPing = this.lastHeard = Date.now();
    }));
    socket.on("message", (data: Buffer, binary: boolean) => {
      if (this.socket !== socket) return;
      this.lastHeard = Date.now();
      if (binary) this.frame(data);
      else this.lost("The server sent something unexpected", SLOW_RETRY_MS);
    });
    socket.on("pong", own(() => {
      this.lastHeard = Date.now();
    }));
    socket.on("unexpected-response", (request, response) => {
      response.resume();
      request.destroy();
      if (this.socket !== socket) return;
      const status = response.statusCode ?? 0;
      this.lost(
        status === 401 ? "The server refused this computer. Check its join key"
          : `The server answered ${status}`,
        status >= 400 && status < 500 ? SLOW_RETRY_MS : undefined,
      );
    });
    socket.on("close", (code) => {
      if (this.socket !== socket) return;
      this.lost(
        code === 4409 ? "Another copy of this computer is connected" : "The connection to the server closed",
        code === 4409 || code === 4400 ? SLOW_RETRY_MS : undefined,
      );
    });
    // Always listened to: an error nobody hears would stop the engine.
    socket.on("error", (error: NodeJS.ErrnoException) => {
      if (this.socket === socket) this.lost(`Could not reach the server (${error.code ?? "connection failed"})`);
    });
  }

  /** Lets go of the socket, so nothing it still says counts. */
  private drop(): void {
    this.socket = undefined;
    for (const channel of this.channels.values()) channel.end();
    this.channels.clear();
  }

  private lost(error: string, wait?: number): void {
    const socket = this.socket;
    this.error = error;
    if (this.openedAt && Date.now() - this.openedAt >= STEADY_MS) this.wait = FIRST_RETRY_MS;
    this.openedAt = 0;
    const delay = wait ?? this.wait * (0.75 + Math.random() / 2);
    this.wait = Math.min(LAST_RETRY_MS, this.wait * 2);
    clearTimeout(this.retry);
    // First of all: whatever goes wrong below, it will try again.
    this.retry = setTimeout(() => this.connect(), delay);
    this.retry.unref();
    this.drop();
    socket?.terminate();
  }

  private tick(): void {
    const now = Date.now();
    const slept = now - this.lastTick > TICK_MS * 3;
    this.lastTick = now;
    if (slept) {
      // The computer was asleep: the old connection is dead, whatever it says.
      this.wait = FIRST_RETRY_MS;
      this.lost("This computer was asleep", 0);
      return;
    }
    for (const channel of this.channels.values()) channel.checkDevice();
    if (this.socket?.readyState !== WebSocket.OPEN) return;
    if (this.lastPing > this.lastHeard && now - this.lastPing >= PONG_WITHIN_MS) {
      this.lost("The server stopped answering");
    } else if (now - Math.max(this.lastPing, this.lastHeard) >= PING_EVERY_MS) {
      this.lastPing = now;
      this.socket.ping();
    }
  }

  private frame(data: Buffer): void {
    if (data.length < HEAD_BYTES) return;
    const type = data[0];
    const connection = data.readUInt32BE(1);
    if (type === Frame.data) {
      this.channels.get(connection)?.receive(data.subarray(HEAD_BYTES));
    } else if (type === Frame.close) {
      this.channels.get(connection)?.end();
      this.channels.delete(connection);
    } else if (type === Frame.open) {
      this.channels.get(connection)?.end();
      if (this.channels.size >= MAX_PHONES) {
        this.lost("The server sent something unexpected", SLOW_RETRY_MS);
        return;
      }
      this.channels.set(connection, this.channel(connection));
    }
  }

  private channel(connection: number): PhoneChannel {
    const config = this.config!;
    const socket = this.socket!;
    const send = (type: number, payload: Buffer) => {
      if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
      const head = Buffer.alloc(HEAD_BYTES);
      head[0] = type;
      head.writeUInt32BE(connection, 1);
      socket.send(Buffer.concat([head, payload]));
    };
    return new PhoneChannel({
      room: roomOf(config.roomSecret),
      keys: keysOf(config),
      machineName: config.name,
      store: this.store,
      rpc: this.rpc,
      send: (record) => send(Frame.data, record),
      close: (code) => {
        this.channels.delete(connection);
        const reason = Buffer.alloc(2);
        reason.writeUInt16BE(code);
        send(Frame.close, reason);
      },
    });
  }
}

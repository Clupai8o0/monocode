import WebSocket, { type RawData } from "ws";

const live = new Set<WebSocket>();

// Messages wait here from the start: one that comes before a test asks for it must not be lost.
type Inbox = { items: { bytes: Uint8Array; binary: boolean }[]; wake(): void };
const inboxes = new WeakMap<WebSocket, Inbox>();

function open(url: string, options: { headers?: Record<string, string>; origin?: string }): WebSocket {
  // The local runtime sends the close at once but keeps the TCP connection, which `ws` waits for.
  const all = { ...options, closeTimeout: 100 };
  const ws = new WebSocket(url, all);
  const inbox: Inbox = { items: [], wake: () => {} };
  inboxes.set(ws, inbox);
  ws.on("message", (data: RawData, binary: boolean) => {
    inbox.items.push({ bytes: toBytes(data), binary });
    inbox.wake();
  });
  live.add(ws);
  return ws;
}

export function wsUrl(httpUrl: string, path: string): string {
  const url = new URL(path, httpUrl);
  url.protocol = "ws:";
  return url.href;
}

export function shutdownClients(): void {
  for (const ws of live) {
    ws.terminate();
  }
  live.clear();
}

export function connect(url: string, headers?: Record<string, string>): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = open(url, { headers });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timed out connecting"));
    }, 5000);
    ws.once("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.once("error", (err: Error) => {
      clearTimeout(timer);
      reject(err);
    });
    ws.once("close", () => {
      live.delete(ws);
    });
  });
}

export function connectClose(url: string, headers?: Record<string, string>): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const ws = open(url, { headers });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) {
        return;
      }
      settled = true;
      ws.terminate();
      reject(new Error("timed out waiting for close"));
    }, 5000);
    ws.once("close", (code: number, reason: Buffer) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      live.delete(ws);
      resolve({ code, reason: reason.toString("utf8") });
    });
    ws.once("error", (err: Error) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      reject(err);
    });
  });
}

export function closed(ws: WebSocket, timeoutMs = 5000): Promise<{ code: number; reason: string }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("timed out waiting for close"));
    }, timeoutMs);
    ws.once("close", (code: number, reason: Buffer) => {
      clearTimeout(timer);
      resolve({ code, reason: reason.toString("utf8") });
    });
  });
}

export async function nextBinary(ws: WebSocket, timeoutMs = 5000): Promise<Uint8Array> {
  const inbox = inboxes.get(ws);
  if (inbox === undefined) {
    throw new Error("not a socket of these tests");
  }
  const until = Date.now() + timeoutMs;
  while (inbox.items.length === 0) {
    const left = until - Date.now();
    if (left <= 0) {
      throw new Error("timed out waiting for a message");
    }
    if (ws.readyState === WebSocket.CLOSED) {
      throw new Error("socket closed while waiting for a message");
    }
    await new Promise<void>((resolve) => {
      inbox.wake = resolve;
      setTimeout(resolve, Math.min(left, 50));
    });
  }
  const { bytes, binary } = inbox.items.shift()!;
  if (!binary) {
    throw new Error("expected a binary frame");
  }
  return bytes;
}

export function socketStatus(url: string, options?: { headers?: Record<string, string>; origin?: string }): Promise<number> {
  return new Promise((resolve, reject) => {
    const ws = open(url, { headers: options?.headers, origin: options?.origin });
    const timer = setTimeout(() => {
      ws.terminate();
      reject(new Error("timed out waiting for a response"));
    }, 5000);
    let settled = false;
    const finish = (status: number) => {
      if (settled) {
        return;
      }
      settled = true;
      clearTimeout(timer);
      ws.terminate();
      live.delete(ws);
      resolve(status);
    };
    ws.on("unexpected-response", (_req, res) => {
      res.resume();
      finish(res.statusCode ?? 0);
    });
    ws.on("open", () => {
      finish(101);
    });
    ws.on("error", (err: Error) => {
      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(err);
      }
    });
  });
}

export function toBytes(data: RawData): Uint8Array {
  if (Array.isArray(data)) {
    const parts = data.map((part) => toBytes(part));
    let len = 0;
    for (const part of parts) {
      len += part.byteLength;
    }
    const out = new Uint8Array(len);
    let offset = 0;
    for (const part of parts) {
      out.set(part, offset);
      offset += part.byteLength;
    }
    return out;
  }
  if (data instanceof ArrayBuffer) {
    return new Uint8Array(data);
  }
  return new Uint8Array(data);
}

export function b64url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

export function randomSecret(): Uint8Array {
  const bytes = new Uint8Array(32);
  crypto.getRandomValues(bytes);
  return bytes;
}

// Independent of the worker: prefix text plus the raw 32 secret bytes.
export async function roomId(secret: Uint8Array): Promise<string> {
  const prefix = new TextEncoder().encode("monocode-relay-room/1\n");
  const data = new Uint8Array(prefix.length + secret.length);
  data.set(prefix, 0);
  data.set(secret, prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return b64url(digest);
}

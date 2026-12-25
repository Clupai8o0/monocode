import { type Env, Room } from "./room";

export { Room };
export type { Env };

const ROOM_RE = /^[A-Za-z0-9_-]{43}$/;
// Room secret below is the raw 32 bytes, not their b64url text.
const ROOM_PREFIX = "monocode-relay-room/1\n";

const worker: ExportedHandler<Env> = {
  fetch(request: Request, env: Env): Promise<Response> {
    return route(request, env);
  },
};

export default worker;

async function route(request: Request, env: Env): Promise<Response> {
  if (request.headers.has("Origin")) {
    return text(403, "forbidden");
  }
  if (request.method !== "GET") {
    return text(405, "method not allowed");
  }
  const path = new URL(request.url).pathname;
  if (path === "/v1/health") {
    return Response.json({ ok: true, protocol: 1 });
  }
  if (path === "/v1/machine") {
    return connectMachine(request, env);
  }
  if (path.startsWith("/v1/phone/")) {
    const room = path.slice("/v1/phone/".length);
    if (room.includes("/")) {
      return text(404, "not found");
    }
    if (!ROOM_RE.test(room)) {
      return text(400, "bad request");
    }
    if (!isUpgrade(request)) {
      return text(426, "upgrade required");
    }
    if (await limited(request, env)) {
      return text(429, "too many requests");
    }
    return forward(request, env, room, "/phone");
  }
  return text(404, "not found");
}

async function connectMachine(request: Request, env: Env): Promise<Response> {
  if (!isUpgrade(request)) {
    return text(426, "upgrade required");
  }
  const secret = bearerSecret(request);
  if (secret === null) {
    return text(400, "bad request");
  }
  if (await limited(request, env)) {
    return text(429, "too many requests");
  }
  if (!(await joinOk(request, env))) {
    return text(401, "unauthorized");
  }
  const room = await roomName(secret);
  if (!ROOM_RE.test(room)) {
    return text(400, "bad request");
  }
  return forward(request, env, room, "/machine");
}

function forward(request: Request, env: Env, room: string, pathname: "/machine" | "/phone"): Promise<Response> {
  const url = new URL(request.url);
  url.pathname = pathname;
  url.search = "";
  url.hash = "";
  // Fresh headers. The room secret, join key, and any client role never go through.
  const headers = new Headers();
  copyHeader(request, headers, "Upgrade");
  copyHeader(request, headers, "Connection");
  copyHeader(request, headers, "Sec-WebSocket-Key");
  copyHeader(request, headers, "Sec-WebSocket-Version");
  copyHeader(request, headers, "Sec-WebSocket-Extensions");
  const stub = env.ROOMS.get(env.ROOMS.idFromName(room));
  return stub.fetch(new Request(url.toString(), { method: "GET", headers }));
}

function copyHeader(from: Request, to: Headers, name: string): void {
  const value = from.headers.get(name);
  if (value !== null) {
    to.set(name, value);
  }
}

function isUpgrade(request: Request): boolean {
  return request.headers.get("Upgrade")?.toLowerCase() === "websocket";
}

function bearerSecret(request: Request): Uint8Array | null {
  const header = request.headers.get("Authorization");
  if (header === null || header.length < 8) {
    return null;
  }
  if (header.slice(0, 7).toLowerCase() !== "bearer ") {
    return null;
  }
  return decodeB64Url32(header.slice(7));
}

// Hash both sides and compare every byte so a wrong key is not faster to reject.
async function joinOk(request: Request, env: Env): Promise<boolean> {
  const expected = env.JOIN_KEY;
  if (expected === undefined || expected.length === 0) {
    return true;
  }
  const provided = request.headers.get("X-MonoCode-Join") ?? "";
  const enc = new TextEncoder();
  const [left, right] = await Promise.all([
    crypto.subtle.digest("SHA-256", enc.encode(provided)),
    crypto.subtle.digest("SHA-256", enc.encode(expected)),
  ]);
  const a = new Uint8Array(left);
  const b = new Uint8Array(right);
  let diff = a.length ^ b.length;
  const n = a.length > b.length ? a.length : b.length;
  for (let i = 0; i < n; i++) {
    diff |= (a[i] ?? 0) ^ (b[i] ?? 0);
  }
  return diff === 0;
}

async function limited(request: Request, env: Env): Promise<boolean> {
  const ip = request.headers.get("CF-Connecting-IP") ?? "unknown";
  const outcome = await env.CONNECTS.limit({ key: ip });
  return !outcome.success;
}

async function roomName(secret: Uint8Array): Promise<string> {
  const prefix = new TextEncoder().encode(ROOM_PREFIX);
  const bytes = new Uint8Array(prefix.length + secret.length);
  bytes.set(prefix, 0);
  bytes.set(secret, prefix.length);
  const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return encodeB64Url(digest);
}

function encodeB64Url(bytes: Uint8Array): string {
  let bin = "";
  for (let i = 0; i < bytes.length; i++) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replaceAll("+", "-").replaceAll("/", "_").replaceAll("=", "");
}

function decodeB64Url32(text: string): Uint8Array | null {
  if (!ROOM_RE.test(text)) {
    return null;
  }
  let bin: string;
  try {
    bin = atob(text.replaceAll("-", "+").replaceAll("_", "/") + "=");
  } catch {
    return null;
  }
  if (bin.length !== 32) {
    return null;
  }
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) {
    out[i] = bin.charCodeAt(i);
  }
  if (encodeB64Url(out) !== text) {
    return null;
  }
  return out;
}

function text(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8" },
  });
}

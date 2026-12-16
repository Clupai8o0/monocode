import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { Agent } from "node:http";
import { Duplex } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineIdentity, parseStopReason, requestLifecycle, waitForHostStop } from "./lifecycle";
import { recordHostStop } from "./boot";

const directories: string[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function listener(mode: "valid" | "wrong" | "close" | "missing" | "oversized") {
  vi.stubGlobal("fetch", async () => new Response("{}"));
  const engine = engineIdentity();
  const secret = randomBytes(32).toString("base64url");
  const requests: Array<{ method?: string; authorized: boolean }> = [];
  let body = "";
  // Exercise Node's HTTP parser and keep-alive pool without opening a port.
  vi.spyOn(Agent.prototype, "createConnection").mockImplementation(() => {
    let pending = "";
    return Object.assign(new Duplex({
      read() {},
      write(chunk, _encoding, done) {
        pending += chunk.toString();
        const [headers, payload] = pending.split("\r\n\r\n");
        const length = Number(/content-length: (\d+)/i.exec(headers)?.[1] ?? 0);
        if (payload === undefined || payload.length < length) return done();
        pending = "";
        const [method, path] = headers.split(" ");
        if (path !== "/lifecycle") return done(new Error("Wrong lifecycle path"));
        requests.push({ method, authorized: /\r\nauthorization:/i.test(headers) });
        const nonce = /x-monocode-challenge: ([a-f0-9]+)/i.exec(headers)?.[1];
        const signer = mode === "wrong" ? engineIdentity() : engine;
        const reply = method === "GET" ? (signer.proof(nonce) ?? "") + (mode === "oversized" ? "!" : "") : "{}";
        if (method === "POST" && !headers.includes(`Bearer ${secret}\r\n`)) {
          return done(new Error("Missing lifecycle authorization"));
        }
        if (method === "POST") body = payload;
        const connection = mode === "close" ? "close" : "keep-alive";
        this.push(`HTTP/1.1 200 OK\r\nConnection: ${connection}\r\nContent-Length: ${reply.length}\r\n\r\n${reply}`);
        done();
      },
    }), { setKeepAlive() {}, setTimeout() {}, unref() {}, ref() {}, destroySoon() { this.destroy(); } });
  });
  return {
    state: { port: 3774, secret, enginePublicKey: mode === "missing" ? undefined : engine.publicKey },
    requests,
    body: () => JSON.parse(body),
  };
}

function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-lifecycle-test-"));
  directories.push(directory);
  const statePath = join(directory, "running.json");
  writeFileSync(statePath, "{}");
  return { directory, statePath, marker: join(directory, "last-stop.json") };
}

describe("host lifecycle", () => {
  it("binds listener proof to the current launch and a fresh challenge", () => {
    const nonce = "a".repeat(32);
    const engine = engineIdentity();
    const key = createPublicKey({
      format: "jwk",
      key: { kty: "OKP", crv: "Ed25519", x: engine.publicKey },
    });
    const valid = (proof: string) =>
      verify(null, Buffer.from(nonce), key, Buffer.from(proof, "base64url"));
    expect(valid(engine.proof(nonce)!)).toBe(true);
    expect(valid(engineIdentity().proof(nonce)!)).toBe(false);
    expect(valid(engine.proof("b".repeat(32))!)).toBe(false);
    expect(engine.proof("invalid")).toBeUndefined();
  });

  it.each([undefined, "stopped", "update"])("accepts stop reason %s", (reason) => {
    expect(parseStopReason(reason)).toBe(reason ?? "stopped");
  });

  it.each([null, "crashed", "rebooted", "", 1, {}])("rejects stop reason %j", (reason) => {
    expect(() => parseStopReason(reason)).toThrow("Invalid stop reason");
  });

  it.each([undefined, "stopped", "update"] as const)("authenticates before sending stop reason %s", async (reason) => {
    const host = listener("valid");
    await requestLifecycle(host.state, "stop", reason);
    expect(host.requests).toEqual([{ method: "GET", authorized: false }, { method: "POST", authorized: true }]);
    expect(host.body()).toEqual({ action: "stop", reason: reason ?? "stopped" });
  });

  it("checks status on the verified connection", async () => {
    const host = listener("valid");
    await requestLifecycle(host.state, "status");
    expect(host.body()).toEqual({ action: "status" });
  });

  it.each(["missing", "wrong", "close", "oversized"] as const)("rejects status without disclosing credentials (%s)", async (mode) => {
    const host = listener(mode);
    await expect(requestLifecycle(host.state, "status")).rejects.toThrow();
    expect(host.requests).toEqual(mode === "missing" ? [] : [{ method: "GET", authorized: false }]);
  });

  it.each(["stopped", "update"] as const)("records %s for an older host only after its state disappears", async (reason) => {
    const s = setup();
    let waits = 0;
    await waitForHostStop(s.directory, reason, async () => {
      waits++;
      expect(existsSync(s.marker)).toBe(false);
      if (waits === 2) {
        rmSync(s.statePath);
      }
    });
    expect(waits).toBe(2);
    expect(JSON.parse(readFileSync(s.marker, "utf8"))).toEqual({ at: expect.any(Number), reason });
  });

  it("preserves the stopping host's own marker", async () => {
    const s = setup();
    recordHostStop(s.directory, "update", () => 123);
    rmSync(s.statePath);
    await waitForHostStop(s.directory, "stopped");
    expect(JSON.parse(readFileSync(s.marker, "utf8"))).toEqual({ at: 123, reason: "update" });
  });

  it("does not record a stop while the host is still running", async () => {
    const s = setup();
    await expect(waitForHostStop(s.directory, "update", async () => {})).rejects.toThrow("still running");
    expect(existsSync(s.marker)).toBe(false);
  });
});

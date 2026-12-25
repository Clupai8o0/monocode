import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, randomBytes, verify } from "node:crypto";
import { Agent } from "node:http";
import { Duplex } from "node:stream";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  IDLE_STOP_WINDOW_MS, askHost, engineIdentity, idleStopInTime, parseStopReason, requestLifecycle, stopIfIdle,
  waitForHostStop,
} from "./lifecycle";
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

describe("stopIfIdle", () => {
  const state = { port: 3774, secret: "secret", pid: 4242 };
  /** A failure before the question was written: the engine never had it. */
  const unsent = new Error("no connection");
  /** An engine that answers each action with the next of its replies; an Error is a refusal. */
  function engine(replies: Record<string, Array<string | Error>>) {
    const asked: Array<Record<string, unknown>> = [];
    const ask = async (_state: unknown, body: { action: string } & Record<string, unknown>, sent?: () => void) => {
      asked.push(body);
      const reply = replies[body.action]?.shift() ?? new Error("refused");
      if (reply !== unsent) sent?.();
      if (reply instanceof Error) throw reply;
      return reply;
    };
    return { asked, ask };
  }
  const stops = (asked: Array<Record<string, unknown>>) => asked.filter((body) => body.action === "stop");
  const idle = '{"busy":0,"idleStop":true}';

  it("stops an idle engine with the question and the stop in one request", async () => {
    const { asked, ask } = engine({ busy: [idle], stop: ['{"stopping":true}'] });
    expect(await stopIfIdle(state, "update", ask, () => true, () => 1_000)).toBe("stopping");
    // Good for less time than the answer is waited for (5 s).
    expect(stops(asked)).toEqual([
      { action: "stop", reason: "update", ifIdle: true, before: 1_000 + IDLE_STOP_WINDOW_MS },
    ]);
    expect(IDLE_STOP_WINDOW_MS).toBeLessThan(5_000);
  });

  it("only carries out an idle stop while its asker still waits", () => {
    expect(idleStopInTime(2_000, 1_999)).toBe(true);
    expect(idleStopInTime(2_000, 2_000)).toBe(true);
    expect(idleStopInTime(2_000, 2_001)).toBe(false);
    // One that names no time, or not a time, is never carried out.
    for (const before of [undefined, null, "2000", Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(idleStopInTime(before, 0)).toBe(false);
    }
  });

  it("is told when its stop was read too late", async () => {
    const { ask } = engine({ busy: [idle], stop: ['{"late":true}'] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("unsure");
  });

  it("leaves a busy engine alone without sending a stop", async () => {
    const { asked, ask } = engine({ busy: ['{"busy":2,"idleStop":true}'] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("busy");
    expect(stops(asked)).toEqual([]);
  });

  it("is refused when a turn began after the first question", async () => {
    const { ask } = engine({ busy: [idle], stop: ['{"busy":1}'] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("busy");
  });

  it.each([
    ["an engine from before the question", new Error("400")],
    ["an engine that counts its turns but would stop whatever it is doing", '{"busy":0}'],
    ["an answer that is not a count", '{"busy":"no","idleStop":true}'],
    ["an answer that is not JSON", "{}{"],
    ["an empty answer", "null"],
  ])("never sends a stop to %s", async (_name, reply) => {
    // An older engine would stop on it whatever it is doing.
    const { asked, ask } = engine({ busy: [reply] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("unsure");
    expect(stops(asked)).toEqual([]);
  });

  it("has nothing to stop when the engine's process is gone", async () => {
    const { asked, ask } = engine({});
    expect(await stopIfIdle(state, "update", ask, () => false)).toBe("gone");
    expect(stops(asked)).toEqual([]);
  });

  it.each([
    ["no answer", new Error("timed out")],
    ["an answer that is not JSON", "{}{"],
    ["an empty answer", "null"],
    ["an answer that says neither", "{}"],
  ])("takes %s to the stop as neither a yes nor a no", async (_name, reply) => {
    // The engine may have stopped, so it is not reported as left running.
    const { ask } = engine({ busy: [idle], stop: [reply] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("lost");
  });

  it("knows a stop that never left was not carried out", async () => {
    // The engine stalled after its first answer. Nothing reached it, so it is left alone.
    const { ask } = engine({ busy: [idle], stop: [unsent] });
    expect(await stopIfIdle(state, "update", ask, () => true)).toBe("unsure");
  });
});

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

  it("says a question left only once it is written to the engine that proved itself", async () => {
    const sent = vi.fn();
    const host = listener("valid");
    await askHost(host.state, { action: "status" }, sent);
    expect(sent).toHaveBeenCalledTimes(1);
    expect(host.requests).toHaveLength(2);
  });

  it.each(["missing", "wrong", "close", "oversized"] as const)("does not say a question left that was never written (%s)", async (mode) => {
    const sent = vi.fn();
    await expect(askHost(listener(mode).state, { action: "status" }, sent)).rejects.toThrow();
    expect(sent).not.toHaveBeenCalled();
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

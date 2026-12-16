import { afterEach, describe, expect, it, vi } from "vitest";
import { createPublicKey, verify } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { engineIdentity, parseStopReason, requestLifecycle, waitForHostStop } from "./lifecycle";
import { recordHostStop } from "./boot";

const directories: string[] = [];
afterEach(() => {
  vi.unstubAllGlobals();
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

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

  it.each([undefined, "stopped", "update"] as const)("sends reason %s in the lifecycle body", async (reason) => {
    const fetch = vi.fn(async () => new Response("{}"));
    vi.stubGlobal("fetch", fetch);
    await requestLifecycle({ port: 3774, secret: "secret" }, "stop", reason);
    const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe("http://127.0.0.1:3774/lifecycle");
    expect(JSON.parse(String(options.body))).toEqual({ action: "stop", reason: reason ?? "stopped" });
    expect(options.headers).toMatchObject({ Authorization: "Bearer secret" });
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

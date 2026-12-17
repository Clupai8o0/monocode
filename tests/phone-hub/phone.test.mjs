import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import snapshot from "./snapshot.json";
import { parsePhoneArgs, pendingAsk, runPhone } from "./phone.mjs";

const connection = ["--url", "http://localhost:123/", "--token", "-device", "--env", "hub"];
const sessionId = "node:mac:s";
const ask = { sessionId, runId: "run-2", requestId: 0 };
const hub = { id: "local", machine: { id: "hub", name: "MacBook Pro" } };
const mac = { id: "node:mac:p", machine: { id: "mac", name: "My Mac" } };

describe("phone arguments", () => {
  it("parses the pairing and command flags, including a token starting with a dash", () => {
    expect(parsePhoneArgs(["projects", ...connection, "--expect-machine", "Mac"])).toMatchObject({
      command: "projects", token: "-device", environmentId: "hub", machine: "Mac",
    });
  });

  it.each([
    ["bad", ...connection],
    ["projects", "--expect-machine", "Mac"],
    ["projects", ...connection, "--expect-machine"],
    ["ask", ...connection, "--project-machine", "Mac"],
    ["approve", ...connection, "--load", "ask", "--decision", "maybe"],
    ["approve", ...connection, "--save", "ask", "--decision", "allow"],
  ])("rejects invalid arguments for %s", (...args) => {
    expect(() => parsePhoneArgs(args)).toThrow();
  });
});

describe("pendingAsk", () => {
  it("only accepts pending tools and keeps request zero and the hub session id", () => {
    expect(pendingAsk(sessionId, snapshot)).toEqual(ask);
    expect(pendingAsk(sessionId, { kind: "unchanged", revision: 9 })).toBeNull();
    expect(pendingAsk(sessionId, { ...snapshot, value: { ...snapshot.value, runId: null } })).toBeNull();
  });

  it("reads changed blocks on deltas and skips decided requests", () => {
    const delta = {
      kind: "delta", base: 8, value: { runId: "run-2", session: { id: sessionId } },
      blockIds: ["d"], blocks: [{ id: "d", role: "tool", approval: { requestId: 0, decided: null } }],
    };
    expect(pendingAsk(sessionId, delta)).toEqual(ask);
    delta.blocks[0].approval.decided = "deny";
    expect(pendingAsk(sessionId, delta)).toBeNull();
  });
});

function mockHost(respond) {
  vi.stubGlobal("fetch", async (url, options) => {
    expect(url).toBe("http://localhost:123/rpc");
    expect(options.method).toBe("POST");
    const headers = new Headers(options.headers);
    expect(headers.get("authorization")).toBe("Bearer -device");
    expect(headers.has("origin")).toBe(false);
    const body = JSON.parse(options.body);
    expect(body).toMatchObject({ version: 1, environmentId: "hub" });
    return Response.json({ result: respond(body.method, body.params) });
  });
}

afterEach(() => vi.unstubAllGlobals());

it("needs a mirrored project as well as a hub project even on a Mac host", async () => {
  const args = parsePhoneArgs(["projects", ...connection, "--expect-machine", "Mac"]);
  mockHost(() => [hub]);
  await expect(runPhone(args)).rejects.toThrow(/Mac/);
  mockHost(() => [mac]);
  await expect(runPhone(args)).rejects.toThrow(/hub/);
  mockHost(() => [hub, mac]);
  expect(await runPhone(args)).toEqual({ hub, remote: mac });
});

it("scans sessions, joins UTF-16 chunks, saves the ask and dispatches it as the phone", async ({ onTestFinished }) => {
  const dir = mkdtempSync(join(tmpdir(), "phone-hub-test-"));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "ask.json");
  const data = JSON.stringify(snapshot);
  const split = data.indexOf("🧪") + 2;
  const offsets = [];
  let receipt;
  mockHost((method, params) => {
    switch (method) {
      case "projects.list":
        return [hub, mac];
      case "sessions.list":
        expect(params).toEqual({ projectId: mac.id });
        return [{ id: "idle" }, { id: sessionId }];
      case "sessions.sync":
        if (params.sessionId === "idle") return { kind: "unchanged", revision: 3 };
        expect(params).toEqual({ sessionId });
        return { kind: "chunked", transfer: "piece", length: data.length };
      case "sessions.syncChunk":
        expect(params).toMatchObject({ sessionId, transfer: "piece" });
        offsets.push(params.offset);
        return { data: params.offset ? data.slice(params.offset) : data.slice(0, split) };
      case "commands.dispatch":
        expect(params).toEqual({
          type: "approve", ...ask, decision: "allow", commandId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        });
        return receipt ?? { commandId: params.commandId, sessionId, revision: 10 };
      default:
        throw new Error(method);
    }
  });
  const find = parsePhoneArgs(["ask", ...connection, "--project-machine", "Mac", "--save", file]);
  expect(await runPhone(find)).toEqual(ask);
  expect(offsets).toEqual([0, split]);
  expect(JSON.parse(readFileSync(file, "utf8"))).toEqual(ask);
  const approve = parsePhoneArgs(["approve", ...connection, "--load", file, "--decision", "allow"]);
  expect(await runPhone(approve)).toMatchObject({ accepted: true });
  receipt = { accepted: true };
  expect(await runPhone(approve)).toMatchObject({ accepted: true });
  receipt = { accepted: false, error: "Mac offline" };
  await expect(runPhone(approve)).rejects.toThrow(/Mac offline/);
  receipt = { accepted: true, sessionId: "node:mac:wrong" };
  await expect(runPhone(approve)).rejects.toThrow(/not accepted/);
  receipt = {};
  await expect(runPhone(approve)).rejects.toThrow();
});

it("rejects empty chunks instead of looping forever", async () => {
  mockHost((method) => ({
    "projects.list": [mac],
    "sessions.list": [{ id: sessionId }],
    "sessions.sync": { kind: "chunked", length: 10, transfer: "chunk" },
    "sessions.syncChunk": { data: "" },
  })[method]);
  const args = parsePhoneArgs(["ask", ...connection, "--project-machine", "Mac", "--save", "unused"]);
  await expect(runPhone(args)).rejects.toThrow(/chunk/i);
});

import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HostChildBackend } from "./child-backend";
import { SecretResolver, secretRedactor } from "./secrets";

const entry = { name: "DEPLOY_KEY", ref: "op://Agents/deploy/key" };
const missing = { name: "OTHER", ref: "op://Agents/missing/key" };

it("masks echoed secrets without breaking numeric JSON protocol fields", () => {
  const redact = secretRedactor(["12345678"]);
  expect(JSON.parse(redact('{"id":12345678,"message":"token 12345678"}'))).toEqual({
    id: 12345678, message: "token [redacted]",
  });
});

it("finds JSON-escaped values and leaves short ones and protocol words alone", () => {
  const redact = secretRedactor(["secret-abc", "ok", "text"]);
  expect(JSON.parse(redact('{"type":"text_delta","status":"ok","value":"secret-\\u0061bc"}'))).toEqual({
    type: "text_delta", status: "ok", value: "[redacted]",
  });
  expect(JSON.parse(secretRedactor(["assistant"])('{"type":"assistant","text":"assistant"}'))).toEqual({
    type: "assistant", text: "[redacted]",
  });
  const plain = '{"type":"text","status":"ok"}';
  expect(redact(plain)).toBe(plain);
});

describe.skipIf(process.platform === "win32")("machine secrets", () => {
  let directory: string;
  let token: string;
  let calls: string;
  let secrets: SecretResolver;

  beforeEach(() => {
    directory = mkdtempSync(join(tmpdir(), "monocode-op-"));
    token = join(directory, "token");
    calls = join(directory, "calls");
    const binary = join(directory, "op");
    writeFileSync(token, "service-token\n", { mode: 0o600 });
    writeFileSync(binary, `#!${process.execPath}
      const [command, flag, ref] = process.argv.slice(2);
      const token = process.env.OP_SERVICE_ACCOUNT_TOKEN;
      require("node:fs").appendFileSync(${JSON.stringify(calls)}, "x");
      // CoreFoundation sets this in the child even with an empty launch environment.
      if (process.platform === "darwin") delete process.env.__CF_USER_TEXT_ENCODING;
      if (Object.keys(process.env).sort().join() !== "HOME,OP_SERVICE_ACCOUNT_TOKEN,PATH" ||
          command !== "read" || flag !== "--no-newline" || !ref || process.argv.length !== 5) {
        process.exitCode = 1;
      } else if (token !== "service-token" || ref.includes("/missing/")) {
        process.stdout.write("private-output");
        process.stderr.write((token !== "service-token" ? "invalid token: " : "not found: ") + token);
        process.exitCode = 1;
      } else if (ref.includes("/nul/")) {
        process.stdout.write("private-output\\0oops");
      } else if (ref.includes("/slow/")) {
        setInterval(() => {}, 1000);
      } else {
        process.stdout.write("  resolved-value\\n");
      }
    `, { mode: 0o700 });
    vi.stubEnv("MONOCODE_OP_TOKEN_FILE", token);
    vi.stubEnv("MONOCODE_OP_BIN", binary);
    vi.stubEnv("UNRELATED_KEY", "parent");
    vi.stubEnv("DEPLOY_KEY", undefined);
    vi.stubEnv("OTHER", undefined);
    secrets = new SecretResolver();
    return () => {
      secrets.clear();
      vi.useRealTimers();
      vi.restoreAllMocks();
      vi.unstubAllEnvs();
      rmSync(directory, { recursive: true, force: true });
    };
  });

  it("skips an empty list and refuses missing, public and non-regular token files", async () => {
    chmodSync(token, 0o640);
    expect(await secrets.resolve([])).toEqual({ env: {}, errors: {} });
    expect(await secrets.check([])).toEqual({ tokenPresent: false, results: {} });
    const rejected = { env: {}, errors: { DEPLOY_KEY: "1Password token file must be private" } };
    expect(await secrets.resolve([entry])).toEqual(rejected);
    const link = join(directory, "link");
    chmodSync(token, 0o600);
    expect(await secrets.check([])).toEqual({ tokenPresent: true, results: {} });
    symlinkSync(token, link);
    vi.stubEnv("MONOCODE_OP_TOKEN_FILE", link);
    expect(await secrets.resolve([entry])).toEqual(rejected);
    vi.stubEnv("MONOCODE_OP_TOKEN_FILE", directory);
    expect(await secrets.resolve([entry])).toEqual(rejected);
    vi.stubEnv("MONOCODE_OP_TOKEN_FILE", join(directory, "missing"));
    expect(await secrets.resolve([entry])).toEqual({ env: {}, errors: { DEPLOY_KEY: expect.stringMatching(/token/i) } });
    expect(existsSync(calls)).toBe(false);
  });

  it("isolates op, preserves whitespace and caches each ref for five minutes or until cleared", async () => {
    vi.stubEnv("NODE_V8_COVERAGE", join(directory, "coverage"));
    const clock = vi.spyOn(Date, "now").mockReturnValue(1000);
    const output = { env: { DEPLOY_KEY: "  resolved-value\n" }, errors: {} };
    expect(await secrets.resolve([entry])).toEqual(output);
    clock.mockReturnValue(300999);
    expect(await secrets.resolve([{ ...entry, name: "SECOND" }])).toEqual({
      env: { SECOND: output.env.DEPLOY_KEY }, errors: {},
    });
    expect(readFileSync(calls, "utf8")).toBe("x");
    clock.mockReturnValue(301000);
    expect(await secrets.resolve([entry])).toEqual(output);
    expect(readFileSync(calls, "utf8")).toBe("xx");
    secrets.clear();
    expect(await secrets.resolve([entry])).toEqual(output);
    expect(readFileSync(calls, "utf8")).toBe("xxx");
  });

  it("re-reads rotated tokens even on a cache hit and reports only fixed errors", async () => {
    await secrets.resolve([entry]);
    writeFileSync(token, "replaced-token");
    expect(await secrets.resolve([entry])).toEqual({
      env: {}, errors: { DEPLOY_KEY: "1Password refused the token" },
    });
    writeFileSync(token, "service-token");
    expect(await secrets.resolve([missing, { ...entry, ref: "op://Agents/nul/key" }])).toEqual({
      env: {}, errors: { OTHER: "not found", DEPLOY_KEY: expect.stringMatching(/invalid/i) },
    });
  });

  it("times out a stalled read after 15 seconds", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const pending = secrets.resolve([{ ...entry, ref: "op://Agents/slow/key" }]);
    vi.advanceTimersByTime(15_000);
    expect(await pending).toEqual({
      env: {}, errors: { DEPLOY_KEY: "timed out" },
    });
  });

  it("does not report an invalidated in-flight check as successful", async () => {
    const pending = secrets.check([entry]);
    secrets.clear();
    expect((await pending).results.DEPLOY_KEY).toMatch(/retry/);
  });

  it("never starts a cancelled child when its lookup finishes", async () => {
    const lookup = Promise.withResolvers<{ env: Record<string, string>; errors: Record<string, string> }>();
    const resolve = vi.fn(() => lookup.promise);
    const backend = new HostChildBackend({}, directory, undefined, undefined, resolve);
    try {
      const start = backend.invoke("harness_spawn", {
        sessionId: "pending", command: process.execPath, args: ["-v"], cwd: directory,
      });
      await vi.waitFor(() => expect(resolve).toHaveBeenCalledOnce());
      await backend.invoke("harness_kill", { sessionId: "pending" });
      lookup.resolve({ env: { DEPLOY_KEY: "resolved-value" }, errors: {} });
      await expect(start).rejects.toThrow(/cancelled/);
    } finally {
      await backend.close();
    }
  });

  it("masks the same credentials in OpenCode HTTP and event stream data", async () => {
    const file = join(directory, "opencode.cjs");
    writeFileSync(file, "process.stdin.resume();");
    const backend = new HostChildBackend({}, directory, undefined, undefined,
      async () => ({ env: { DEPLOY_KEY: "private-key" }, errors: {} }));
    const events: string[] = [];
    await backend.listen<{ data: string }>("harness-sse", ({ payload }) => events.push(payload.data));
    const url = "http://127.0.0.1:47600";
    vi.stubGlobal("fetch", vi.fn()
      .mockResolvedValueOnce(new Response("invalid private-key", { status: 400 }))
      .mockResolvedValueOnce(new Response('data: {"message":"private-key"}\n\n')));
    try {
      await backend.invoke("harness_spawn", {
        sessionId: "http", command: file, cwd: directory, binaryProvider: "opencode",
        args: ["serve", "--hostname=127.0.0.1", "--port=47600"],
      });
      expect(await backend.invoke("harness_http", { url, method: "GET" }))
        .toEqual({ status: 400, body: "invalid [redacted]" });
      await backend.invoke("harness_sse_open", { url, sessionId: "stream" });
      await vi.waitFor(() => expect(events).toEqual(['{"message":"[redacted]"}']));
    } finally {
      vi.unstubAllGlobals();
      await backend.close();
    }
  });

  it("launches a real child with only successful values and keeps failures out of the environment", async () => {
    const file = join(directory, "agent.cjs");
    writeFileSync(file, `
      console.log(process.env.DEPLOY_KEY === "  resolved-value\\n" && !process.env.OTHER &&
        !process.env.OP_SERVICE_ACCOUNT_TOKEN && !process.env.MONOCODE_OP_TOKEN_FILE);
      console.log(JSON.stringify({ message: process.env.DEPLOY_KEY }));
      process.stderr.write("bad credential: " + process.env.DEPLOY_KEY.trimEnd());
    `);
    const backend = new HostChildBackend({}, directory, undefined, undefined,
      () => secrets.resolve([entry, missing]));
    // The engine's own copy of a configured name must not reach the agent when the lookup fails.
    vi.stubEnv("OTHER", "inherited-value");
    const lines: string[] = [];
    const diagnostics: string[] = [];
    await backend.listen<{ line: string }>("harness-stdout", ({ payload }) => lines.push(payload.line));
    await backend.listen<{ line: string }>("harness-stderr", ({ payload }) => diagnostics.push(payload.line));
    try {
      await backend.invoke("harness_spawn", { sessionId: "test", command: file, cwd: directory, args: [] });
      await vi.waitFor(() => {
        expect(diagnostics).toHaveLength(1);
        expect(lines).toHaveLength(2);
      });
      expect(lines).toEqual(["true", '{"message":"[redacted]"}']);
      expect(diagnostics).toEqual(["bad credential: [redacted]"]);
      expect(secrets.lastErrors).toEqual({ OTHER: "not found" });
      expect(process.env.DEPLOY_KEY).toBeUndefined();
    } finally {
      vi.unstubAllEnvs();
      await backend.close();
    }
  });
});

it("accepts item and field names with inner spaces but not edge spaces or control characters", async () => {
  const { isSecretRef } = await import("./secrets");
  expect(isSecretRef("op://Agents/Alpaca paper/username")).toBe(true);
  expect(isSecretRef("op://Agents/app/section name/api key")).toBe(true);
  for (const bad of ["op://Agents/ app/key", "op://Agents/app /key", "op://Agents/app/key\n", "op://Agents/a\tb/key",
    "op://Personal/app/key", "op://Agents/app", "op://Agents/a/b/c/d", "op://Agents/\u0001app/key", "op://Agents/app/key\u007f"]) {
    expect(isSecretRef(bad), bad).toBe(false);
  }
});

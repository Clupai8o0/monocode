import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, lstatSync, openSync, readFileSync, type Stats } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { debuglog } from "node:util";

// Item and field names may contain inner spaces ("Alpaca paper"), not control characters.
export const SECRET_REF = /^op:\/\/Agents\/[^/\s\x00-\x1f\x7f](?:[^/\x00-\x1f\x7f]*[^/\s\x00-\x1f\x7f])?\/[^/\s\x00-\x1f\x7f](?:[^/\x00-\x1f\x7f]*[^/\s\x00-\x1f\x7f])?(\/[^/\s\x00-\x1f\x7f](?:[^/\x00-\x1f\x7f]*[^/\s\x00-\x1f\x7f])?)?$/;
export const ENV_NAME = /^[A-Z_][A-Z0-9_]{0,63}$/;
const reserved = new Set([
  "PATH", "HOME", "USER", "SHELL", "PWD", "TMPDIR", "NODE_OPTIONS", "NODE_PATH",
  "LD_PRELOAD", "LD_LIBRARY_PATH", "NODE_DEBUG",
  // The Node guard treats these values as output paths.
  "NODE_V8_COVERAGE", "NODE_COMPILE_CACHE", "NODE_REDIRECT_WARNINGS",
  // providerEnv and accountEnv own these names, including deliberate unsets.
  "OPENROUTER_API_KEY", "CLAUDE_CONFIG_DIR", "CLAUDE_SECURESTORAGE_CONFIG_DIR",
  "ANTHROPIC_API_KEY", "ANTHROPIC_AUTH_TOKEN", "CLAUDE_CODE_OAUTH_TOKEN",
  "CODEX_HOME", "OPENAI_API_KEY", "CODEX_API_KEY", "CODEX_ACCESS_TOKEN",
]);

export function isSecretName(name: unknown): name is string {
  return typeof name === "string" && ENV_NAME.test(name) &&
    !/^(DYLD_|MONOCODE_|OP_)/.test(name) && !reserved.has(name);
}

export function isSecretRef(ref: unknown): ref is string {
  return typeof ref === "string" && !ref.includes("\0") && SECRET_REF.test(ref);
}

// Values shorter than this are not masked: they would match ordinary protocol
// words ("ok", "text") and corrupt provider messages.
export const REDACT_MIN_LENGTH = 8;

// Provider protocols route messages on these fields; masking them would make
// the harness drop or misread a frame.
const PROTOCOL_KEYS = new Set([
  "type", "subtype", "role", "id", "uuid", "method", "event", "kind", "status",
  "jsonrpc", "model", "session_id", "sessionId", "tool_use_id", "parent_tool_use_id",
]);

// Providers sometimes echo credentials in diagnostics or JSON errors. Mask
// them before the harness can log the line or turn it into a session event.
// Best effort only: an agent holds the value and can always print it in a
// form this cannot recognise (split across stream events, encoded, ...).
export function secretRedactor(values: string[]): (line: string) => string {
  const variants = new Set(values.flatMap((value) => [
    value, JSON.stringify(value).slice(1, -1), ...value.split(/\r?\n/),
  ]));
  const needles = [...variants]
    .filter((value) => value.length >= REDACT_MIN_LENGTH)
    .sort((a, b) => b.length - a.length);
  const mask = (text: string) => {
    for (const value of needles) {
      if (text.includes(value)) text = text.replaceAll(value, "[redacted]");
    }
    return text;
  };
  const hit = (text: string) => needles.some((value) => text.includes(value));
  return (line) => {
    if (!needles.length) return line;
    // Replacing text in a raw protocol frame can corrupt numbers and keys, and
    // JSON escapes (\u0041) can hide a value from a raw substring check.
    if (/^\s*[\[{]/.test(line)) {
      try {
        let found = false;
        const parsed = JSON.parse(line, (_, value) => {
          if (typeof value === "string" && hit(value)) found = true;
          return value;
        });
        return found
          ? JSON.stringify(parsed, (key, value) =>
            typeof value === "string" && !PROTOCOL_KEYS.has(key) ? mask(value) : value)
          : line;
      } catch {
        // Non-JSON diagnostics can also start with a bracket.
      }
    }
    return hit(line) ? mask(line) : line;
  };
}

type SecretRef = { name: string; ref: string };
type Resolution = { env: Record<string, string>; errors: Record<string, string> };
type ReadResult = { value: string } | { error: string };
const PRIVATE_FILE = "1Password token file must be private";
const MISSING_TOKEN = "1Password token file is missing";
const CACHE_MS = 5 * 60_000;

function tokenPath(): string {
  return process.env.MONOCODE_OP_TOKEN_FILE || join(homedir(), ".config", "op", "agents.token");
}

// Windows hosts are refused: file modes there say nothing about who can read it.
function privateFile(file: Stats): boolean {
  return process.platform !== "win32" && file.isFile() && (file.mode & 0o077) === 0;
}

function tokenFilePresent(): boolean {
  try {
    const file = lstatSync(tokenPath());
    return privateFile(file) && file.size > 0;
  } catch {
    return false;
  }
}

function readToken(): ReadResult {
  try {
    // Check the open descriptor, so a replacement cannot race the permission check.
    const flags = process.platform === "win32" ? 0 : constants.O_NOFOLLOW | constants.O_NONBLOCK;
    const fd = openSync(tokenPath(), constants.O_RDONLY | flags);
    try {
      if (!privateFile(fstatSync(fd))) return { error: PRIVATE_FILE };
      const value = readFileSync(fd, "utf8").trim();
      return value && !value.includes("\0") ? { value } : { error: MISSING_TOKEN };
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    return { error: (error as NodeJS.ErrnoException).code === "ENOENT" ? MISSING_TOKEN : PRIVATE_FILE };
  }
}

// Do not propagate child process errors: they may include stdout, stderr or env.
function readSecret(ref: string, token: string): Promise<ReadResult> {
  // Node's child_process debug output includes the complete spawn environment.
  if (debuglog("child_process").enabled) {
    return Promise.resolve({ error: "disable child process debugging" });
  }
  return new Promise<ReadResult>((resolve) => {
    const child = spawn(process.env.MONOCODE_OP_BIN || "op", ["read", "--no-newline", ref], {
      env: {
        PATH: process.env.PATH ?? "",
        HOME: process.env.HOME ?? homedir(),
        OP_SERVICE_ACCOUNT_TOKEN: token,
        // Node otherwise copies its parent's coverage setting even with an explicit env.
        NODE_V8_COVERAGE: undefined,
      },
      stdio: ["ignore", "pipe", "pipe"],
      windowsHide: true,
    });
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      resolve({ error: "timed out" });
    }, 15_000);
    child.once("error", (error: NodeJS.ErrnoException) => {
      clearTimeout(timer);
      resolve({ error: error.code === "ENOENT" ? "op is not installed" : "op failed" });
    });
    let stdout = "";
    let stderr = "";
    child.stdout?.setEncoding("utf8").on("data", (chunk: string) => {
      stdout += chunk;
      if (Buffer.byteLength(stdout) > 128 * 1024) {
        child.kill("SIGKILL");
        resolve({ error: "invalid secret value" });
      }
    });
    child.stderr?.setEncoding("utf8").on("data", (chunk: string) => {
      if (stderr.length < 4096) stderr += chunk;
    });
    child.once("close", (code) => {
      clearTimeout(timer);
      if (code !== 0) {
        const refused = /unauthorized|forbidden|invalid token|token.*(invalid|expired|refused)|authentication|service account|\b40[13]\b/i.test(stderr);
        resolve({ error: refused ? "1Password refused the token" : "not found" });
      } else if (stdout.includes("\0") || stdout === token) {
        resolve({ error: "invalid secret value" });
      } else {
        resolve({ value: stdout });
      }
    });
  }).catch(() => ({ error: "op failed" }));
}

/** One resolver per engine. Only references belong in the store. */
export class SecretResolver {
  private cache = new Map<string, { expires: number; timer: NodeJS.Timeout; read: Promise<ReadResult> }>();
  private tokenHash?: string;
  lastErrors: Resolution["errors"] = {};

  clear(): void {
    for (const entry of this.cache.values()) clearTimeout(entry.timer);
    this.cache = new Map();
    this.tokenHash = undefined;
    this.lastErrors = {};
  }

  async resolve(refs: SecretRef[]): Promise<Resolution> {
    const env: Resolution["env"] = {};
    const errors: Resolution["errors"] = {};
    if (!refs.length) return { env, errors };
    const token = readToken();
    const hash = "value" in token ? createHash("sha256").update(token.value).digest("hex") : undefined;
    if (hash !== this.tokenHash) {
      this.clear();
      this.tokenHash = hash;
    }
    const cache = this.cache;
    const resolveOne = async ({ name, ref }: SecretRef) => {
      if (!isSecretName(name) || !isSecretRef(ref)) {
        errors[name] = "invalid secret reference";
        return;
      }
      if ("error" in token) {
        errors[name] = token.error;
        return;
      }
      let entry = cache.get(ref);
      if (!entry || entry.expires <= Date.now()) {
        if (entry) clearTimeout(entry.timer);
        const timer = setTimeout(() => cache.delete(ref), CACHE_MS).unref();
        entry = { expires: Date.now() + CACHE_MS, timer, read: readSecret(ref, token.value) };
        cache.set(ref, entry);
      }
      const result = await entry.read;
      if ("error" in result) {
        clearTimeout(entry.timer);
        if (cache.get(ref) === entry) cache.delete(ref);
        errors[name] = result.error;
      } else {
        env[name] = result.value;
      }
    };
    // Limit concurrent CLI processes even if a device adds many references.
    for (let i = 0; i < refs.length && cache === this.cache; i += 4) {
      await Promise.all(refs.slice(i, i + 4).map(resolveOne));
    }
    // A concurrent edit or token rotation invalidates outstanding lookups too.
    if (cache !== this.cache) {
      return { env: {}, errors: Object.fromEntries(refs.map(({ name }) => [name, "secrets changed, retry"])) };
    }
    this.lastErrors = errors;
    return { env, errors };
  }

  async check(refs: SecretRef[]) {
    const { errors } = await this.resolve(refs);
    const tokenPresent = refs.length ? this.tokenHash !== undefined : tokenFilePresent();
    return {
      tokenPresent,
      results: Object.fromEntries(refs.map(({ name }) => [name, errors[name] ?? "ok"])),
    };
  }
}

import { afterEach, describe, expect, it } from "vitest";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { accountEnv, addAccount, listAccounts, removeAccount } from "./accounts";

const directories: string[] = [];
afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});
function setup() {
  const directory = mkdtempSync(join(tmpdir(), "monocode-accounts-"));
  directories.push(directory);
  return { directory, account: { id: "work", provider: "claude" as const, home: directory } };
}

describe("host accounts", () => {
  it("adds, lists and removes accounts without removing their homes", () => {
    const { directory, account } = setup();
    expect(listAccounts(directory)).toEqual([]);
    addAccount(directory, account);
    addAccount(directory, { ...account, id: "codex-work", provider: "codex", label: "Work Codex" });
    expect(listAccounts(directory)).toEqual([
      { ...account, label: "work" },
      { ...account, id: "codex-work", provider: "codex", label: "Work Codex" },
    ]);
    removeAccount(directory, "work");
    expect(listAccounts(directory).map((a) => a.id)).toEqual(["codex-work"]);
    expect(statSync(directory).isDirectory()).toBe(true);
    expect(() => removeAccount(directory, "missing")).toThrow('Unknown account "missing" on this host');
  });

  it("writes a private file, including when updating an existing file", () => {
    const { directory, account } = setup();
    addAccount(directory, account);
    const path = join(directory, "accounts.json");
    expect(JSON.parse(readFileSync(path, "utf8"))).toEqual([{ ...account, label: "work" }]);
    if (process.platform !== "win32") {
      expect(statSync(path).mode & 0o777).toBe(0o600);
      chmodSync(path, 0o644);
      removeAccount(directory, "work");
      expect(statSync(path).mode & 0o777).toBe(0o600);
    }
  });

  it.each([
    { id: "../work" }, { id: "Work" }, { id: "" }, { id: "default" }, { id: "x".repeat(33) },
    { provider: "grok" }, { home: "relative" }, { label: "x".repeat(65) }, { label: 42 }, { label: null },
  ])("rejects invalid account fields: %j", (invalid) => {
    const { directory, account } = setup();
    expect(() => addAccount(directory, { ...account, ...invalid } as never)).toThrow(/Invalid/);
    expect(listAccounts(directory)).toEqual([]);
  });

  it("rejects duplicates, missing homes and non-directory homes", () => {
    const { directory, account } = setup();
    addAccount(directory, account);
    expect(() => addAccount(directory, account)).toThrow(/already exists/);
    expect(() => addAccount(directory, { ...account, id: "missing", home: join(directory, "missing") })).toThrow(/home/);
    const file = join(directory, "file");
    writeFileSync(file, "text");
    expect(() => addAccount(directory, { ...account, id: "file", home: file })).toThrow(/directory/);
  });

  it.each(["broken json", "{}", "[null]", '[{"id":"work"}]'])("reports a broken accounts file: %s", (contents) => {
    const { directory, account } = setup();
    const path = join(directory, "accounts.json");
    writeFileSync(path, contents);
    expect(() => listAccounts(directory)).toThrow(/accounts\.json/);
    expect(() => addAccount(directory, account)).toThrow(/accounts\.json/);
    expect(() => removeAccount(directory, "work")).toThrow(/accounts\.json/);
    expect(readFileSync(path, "utf8")).toBe(contents);
  });

  it("rejects duplicate ids in a stored file", () => {
    const { directory, account } = setup();
    writeFileSync(join(directory, "accounts.json"), JSON.stringify([
      { ...account, label: "work" }, { ...account, label: "work" },
    ]));
    expect(() => listAccounts(directory)).toThrow(/accounts\.json.*already exists/);
  });

  it("returns environment overrides that isolate Claude and Codex logins", () => {
    const { directory, account } = setup();
    addAccount(directory, account);
    addAccount(directory, { ...account, id: "code", provider: "codex" });
    expect(accountEnv(directory, "claude", "work")).toEqual({
      CLAUDE_CONFIG_DIR: directory, CLAUDE_SECURESTORAGE_CONFIG_DIR: directory,
      ANTHROPIC_API_KEY: undefined, ANTHROPIC_AUTH_TOKEN: undefined, CLAUDE_CODE_OAUTH_TOKEN: undefined,
    });
    expect(accountEnv(directory, "codex", "code")).toEqual({
      CODEX_HOME: directory, OPENAI_API_KEY: undefined, CODEX_API_KEY: undefined, CODEX_ACCESS_TOKEN: undefined,
    });
    expect(() => accountEnv(directory, "codex", "work")).toThrow(/provider/);
    expect(() => accountEnv(directory, "claude", "unknown")).toThrow('Unknown account "unknown" on this host');
  });

  it("leaves the default login unchanged without reading the registry", () => {
    const { directory } = setup();
    writeFileSync(join(directory, "accounts.json"), "broken");
    expect(accountEnv(directory, "claude", "default")).toEqual({});
    expect(accountEnv(directory, "codex")).toEqual({});
  });

  it("keeps stale homes removable and other accounts usable", () => {
    const { directory, account } = setup();
    const home = join(directory, "stale");
    mkdirSync(home);
    addAccount(directory, { ...account, id: "stale", home });
    addAccount(directory, account);
    rmSync(home, { recursive: true });
    expect(listAccounts(directory)).toHaveLength(2);
    expect(accountEnv(directory, "claude", "work").CLAUDE_CONFIG_DIR).toBe(directory);
    expect(() => accountEnv(directory, "claude", "stale")).toThrow(/home/);
    expect(() => accountEnv(directory, "claude", "stale")).toThrow(/^Account "stale" home is unavailable on this host$/);
    removeAccount(directory, "stale");
    expect(listAccounts(directory).map((a) => a.id)).toEqual(["work"]);
  });

  it("rejects concurrent registry writers without losing an update", () => {
    const { directory, account } = setup();
    addAccount(directory, account);
    writeFileSync(join(directory, "accounts.lock"), "another writer");
    expect(() => addAccount(directory, { ...account, id: "other" })).toThrow(/accounts.*being updated/);
    expect(() => removeAccount(directory, "work")).toThrow(/accounts.*being updated/);
    expect(listAccounts(directory).map((a) => a.id)).toEqual(["work"]);
    rmSync(join(directory, "accounts.lock"));
    removeAccount(directory, "work");
    expect(listAccounts(directory)).toEqual([]);
  });
});

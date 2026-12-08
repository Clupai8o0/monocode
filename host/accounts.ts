import { chmodSync, closeSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { HOST_ACCOUNT_ID, type HostAccount } from "../src/features/connections/model/protocol";

type StoredAccount = HostAccount & { home: string };
type NewAccount = Omit<StoredAccount, "label"> & { label?: string };

function validateAccount(value: unknown): StoredAccount {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid account entry");
  }
  const account = value as Record<string, unknown>;
  if (typeof account.id !== "string" || !HOST_ACCOUNT_ID.test(account.id) || account.id === "default") {
    throw new Error("Invalid account ID");
  }
  if (account.provider !== "claude" && account.provider !== "codex") {
    throw new Error("Invalid account provider; use claude or codex");
  }
  if (typeof account.label !== "string" || account.label.length > 64) {
    throw new Error("Invalid account label; maximum 64 characters");
  }
  if (typeof account.home !== "string" || !isAbsolute(account.home)) {
    throw new Error("Invalid account home; use an absolute directory");
  }
  return { id: account.id, provider: account.provider, label: account.label, home: account.home };
}

function validateHome(home: string): void {
  let info;
  try {
    info = statSync(home);
  } catch (error) {
    throw new Error(`Invalid account home "${home}": ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!info.isDirectory()) {
    throw new Error(`Invalid account home "${home}": not a directory`);
  }
}

export function listAccounts(directory: string): StoredAccount[] {
  const path = join(directory, "accounts.json");
  let contents: string;
  try {
    contents = readFileSync(path, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return [];
    }
    throw new Error(`Could not read ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
  try {
    const parsed: unknown = JSON.parse(contents);
    if (!Array.isArray(parsed)) {
      throw new Error("Expected an array of accounts");
    }
    const accounts = parsed.map(validateAccount);
    const ids = new Set<string>();
    for (const account of accounts) {
      if (ids.has(account.id)) {
        throw new Error(`Account "${account.id}" already exists`);
      }
      ids.add(account.id);
    }
    return accounts;
  } catch (error) {
    throw new Error(`Invalid ${path}: ${error instanceof Error ? error.message : String(error)}`);
  }
}

function saveAccounts(directory: string, accounts: StoredAccount[]): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const temporary = join(directory, `accounts-${randomUUID()}.tmp`);
  try {
    writeFileSync(temporary, `${JSON.stringify(accounts, null, 2)}\n`, { mode: 0o600, flag: "wx" });
    chmodSync(temporary, 0o600);
    renameSync(temporary, join(directory, "accounts.json"));
  } finally {
    rmSync(temporary, { force: true });
  }
}

function withAccountLock(directory: string, update: () => void): void {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const path = join(directory, "accounts.lock");
  let lock: number;
  try {
    lock = openSync(path, "wx", 0o600);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      throw new Error("Host accounts are being updated; retry or check for a stale accounts.lock on this host");
    }
    throw error;
  }
  try {
    writeFileSync(lock, String(process.pid));
    update();
  } finally {
    closeSync(lock);
    rmSync(path, { force: true });
  }
}

export function addAccount(directory: string, input: NewAccount): void {
  withAccountLock(directory, () => {
    const accounts = listAccounts(directory);
    const account = validateAccount({ ...input, label: input.label === undefined ? input.id : input.label });
    validateHome(account.home);
    if (accounts.some((existing) => existing.id === account.id)) {
      throw new Error(`Account "${account.id}" already exists`);
    }
    saveAccounts(directory, [...accounts, account]);
  });
}

export function removeAccount(directory: string, id: string): void {
  withAccountLock(directory, () => {
    const accounts = listAccounts(directory);
    if (!accounts.some((account) => account.id === id)) {
      throw new Error(`Unknown account "${id}" on this host`);
    }
    saveAccounts(directory, accounts.filter((account) => account.id !== id));
  });
}

/** Undefined values remove inherited credentials when merged into spawn's env. */
export function accountEnv(directory: string, provider: string, id?: string): NodeJS.ProcessEnv {
  if (id === undefined || id === "default") {
    return {};
  }
  let accounts: StoredAccount[];
  try {
    accounts = listAccounts(directory);
  } catch (error) {
    throw new Error("Could not read accounts.json on this host; check its format and permissions", { cause: error });
  }
  const account = accounts.find((account) => account.id === id);
  if (!account) {
    throw new Error(`Unknown account "${id}" on this host`);
  }
  if (account.provider !== provider) {
    throw new Error(`Account "${id}" has provider ${account.provider}, not ${provider}`);
  }
  try {
    validateHome(account.home);
  } catch (error) {
    throw new Error(`Account "${id}" home is unavailable on this host`, { cause: error });
  }
  if (provider === "claude") {
    return {
      CLAUDE_CONFIG_DIR: account.home,
      CLAUDE_SECURESTORAGE_CONFIG_DIR: account.home,
      ANTHROPIC_API_KEY: undefined,
      ANTHROPIC_AUTH_TOKEN: undefined,
      CLAUDE_CODE_OAUTH_TOKEN: undefined,
    };
  }
  return {
    CODEX_HOME: account.home,
    OPENAI_API_KEY: undefined,
    CODEX_API_KEY: undefined,
    CODEX_ACCESS_TOKEN: undefined,
  };
}

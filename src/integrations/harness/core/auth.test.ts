import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const child = vi.hoisted(() => ({
  killChild: vi.fn(async () => undefined),
  spawnChild: vi.fn(async () => undefined),
  stopAndWaitForChildExit: vi.fn(async (_id: string, stop: () => Promise<void>) => stop()),
  unwatchChild: vi.fn(),
  watchChild: vi.fn(),
  resolveClaudeBinary: vi.fn(async () => ({ path: "/bin/claude" })),
  resolveCodexBinary: vi.fn(async () => ({ path: "/bin/codex" })),
  resolveCursorBinary: vi.fn(async () => ({ path: "/bin/agent" })),
  resolveGrokBinary: vi.fn(async () => ({ path: "/bin/grok" })),
  resolveFxBinary: vi.fn(async () => ({ path: "/bin/fx" })),
}));

vi.mock("./child", () => child);
vi.mock("../../../platform/tauri/fs", () => ({ homeDir: vi.fn(async () => "/home/alice") }));
vi.mock("@tauri-apps/api/window", () => ({
  getCurrentWindow: () => ({ label: "test-window" }),
}));

import {
  harnessLoginArgs,
  isHarnessAuthError,
  latestTurnNeedsHarnessLogin,
  LOGIN_OPENING_MS,
  loginHarness,
  reopenHarnessLogin,
  resetHarnessLoginState,
  supportsHarnessLogin,
} from "./auth";

let clock = 0;
/** Past the window in which a fresh sign-in is left alone. */
const browserHadItsChance = () => { clock += LOGIN_OPENING_MS; };

afterEach(() => vi.restoreAllMocks());

beforeEach(() => {
  clock = 1_000_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  resetHarnessLoginState();
  vi.clearAllMocks();
});

describe("harness login", () => {
  it("advertises only deterministic account login commands", () => {
    expect(harnessLoginArgs("claude")).toEqual(["auth", "login"]);
    expect(harnessLoginArgs("codex")).toEqual(["login"]);
    expect(harnessLoginArgs("cursor")).toEqual(["login"]);
    expect(harnessLoginArgs("grok")).toEqual(["login", "--oauth"]);
    expect(harnessLoginArgs("fx")).toEqual(["login", "vercel"]);
    expect(supportsHarnessLogin("opencode")).toBe(false);
    expect(supportsHarnessLogin("pi")).toBe(false);
    expect(supportsHarnessLogin("omp")).toBe(false);
  });

  it("recognizes provider authentication failures without matching unrelated errors", () => {
    expect(
      isHarnessAuthError(
        "Authentication required\n\nGrok Build is not signed in. Run `grok login` in a terminal.",
      ),
    ).toBe(true);
    expect(isHarnessAuthError("Claude sign-in expired")).toBe(true);
    expect(isHarnessAuthError("Provider request timed out")).toBe(false);
  });

  it("only carries an authentication failure through its current turn", () => {
    const error = {
      role: "system" as const,
      notice: "error" as const,
      text: "Grok Build is not signed in.",
    };
    expect(latestTurnNeedsHarnessLogin([error])).toBe(true);
    expect(
      latestTurnNeedsHarnessLogin([
        error,
        { role: "user", text: "Retry this", notice: undefined },
      ]),
    ).toBe(false);
  });

  it("launches Claude's official login command and waits for success", async () => {
    const login = loginHarness("claude");
    await vi.waitFor(() => expect(child.watchChild).toHaveBeenCalledOnce());
    expect(child.spawnChild).toHaveBeenCalledWith(
      "monocode-provider-login-test-window-claude",
      "/bin/claude",
      ["auth", "login"],
      "/home/alice",
      undefined,
      "claude",
    );

    const onExit = child.watchChild.mock.calls[0]?.[2] as
      ((code: number | null) => void) | undefined;
    onExit?.(0);
    await expect(login).resolves.toBeUndefined();
  });

  it("isolates a named Codex account during sign-in", async () => {
    const login = loginHarness("codex", "account-work");
    await vi.waitFor(() => expect(child.watchChild).toHaveBeenCalledOnce());
    expect(child.spawnChild).toHaveBeenCalledWith(
      "monocode-provider-login-test-window-codex-account-work",
      "/bin/codex",
      ["login"],
      "/home/alice",
      { provider: "codex", id: "account-work" },
      "codex",
    );

    const onExit = child.watchChild.mock.calls[0]?.[2] as
      | ((code: number | null) => void)
      | undefined;
    onExit?.(0);
    await expect(login).resolves.toBeUndefined();
  });

  it("deduplicates repeated login clicks", async () => {
    const first = loginHarness("codex");
    const second = loginHarness("codex");
    expect(second).toBe(first);
    await vi.waitFor(() => expect(child.watchChild).toHaveBeenCalledOnce());

    const onExit = child.watchChild.mock.calls[0]?.[2] as
      ((code: number | null) => void) | undefined;
    onExit?.(0);
    await first;
    expect(child.spawnChild).toHaveBeenCalledOnce();
  });

  it("restarts a waiting sign-in so the browser opens again", async () => {
    const login = loginHarness("claude", "account-work");
    await vi.waitFor(() => expect(child.spawnChild).toHaveBeenCalledOnce());
    child.killChild.mockClear();

    expect(await reopenHarnessLogin("claude", "account-work")).toBe(true);
    expect(child.killChild).not.toHaveBeenCalled();
    browserHadItsChance();
    expect(await reopenHarnessLogin("claude", "account-work")).toBe(true);
    expect(child.killChild).toHaveBeenCalledExactlyOnceWith(
      "monocode-provider-login-test-window-claude-account-work",
    );
    expect(child.spawnChild).toHaveBeenCalledTimes(2);
    expect(child.spawnChild.mock.calls[1]).toEqual(child.spawnChild.mock.calls[0]);

    const onExit = child.watchChild.mock.calls[1]?.[2] as
      ((code: number | null) => void) | undefined;
    onExit?.(0);
    await expect(login).resolves.toBeUndefined();
    expect(await reopenHarnessLogin("claude", "account-work")).toBe(false);
    expect(child.spawnChild).toHaveBeenCalledTimes(2);
  });

  it("restarts once when reopen is clicked twice, and only that account", async () => {
    const login = loginHarness("claude");
    await vi.waitFor(() => expect(child.spawnChild).toHaveBeenCalledOnce());
    browserHadItsChance();
    expect(await reopenHarnessLogin("claude", "account-work")).toBe(false);
    expect(child.spawnChild).toHaveBeenCalledOnce();
    await Promise.all([
      reopenHarnessLogin("claude", "default"),
      reopenHarnessLogin("claude"),
    ]);
    expect(child.spawnChild).toHaveBeenCalledTimes(2);
    const onExit = child.watchChild.mock.calls[1]?.[2] as
      ((code: number | null) => void) | undefined;
    onExit?.(0);
    await login;
  });

  it("starts the next attempt only once the old login is gone", async () => {
    let gone: (() => void) | undefined;
    child.stopAndWaitForChildExit.mockImplementationOnce(async (_id, stop) => {
      await stop();
      await new Promise<void>((resolve) => { gone = resolve; });
      throw new Error("Child exit was not confirmed");
    });
    const login = loginHarness("claude");
    await vi.waitFor(() => expect(child.spawnChild).toHaveBeenCalledOnce());
    browserHadItsChance();
    const reopened = reopenHarnessLogin("claude");
    await vi.waitFor(() => expect(gone).toBeDefined());
    expect(child.spawnChild).toHaveBeenCalledOnce();
    gone?.();
    await reopened;
    expect(child.spawnChild).toHaveBeenCalledTimes(2);
    const onExit = child.watchChild.mock.calls[1]?.[2] as
      ((code: number | null) => void) | undefined;
    onExit?.(0);
    await login;
  });

  it("fails the sign-in when the old login cannot be stopped", async () => {
    const login = loginHarness("claude");
    await vi.waitFor(() => expect(child.spawnChild).toHaveBeenCalledOnce());
    browserHadItsChance();
    child.killChild.mockRejectedValueOnce(new Error("no"));
    const failed = expect(login).rejects.toThrow("Could not restart");
    await reopenHarnessLogin("claude");
    await failed;
    expect(child.spawnChild).toHaveBeenCalledOnce();
  });

  it("gives a reopened sign-in a full ten minutes", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const login = loginHarness("claude");
      const failed = expect(login).rejects.toThrow("sign-in timed out");
      const settled = vi.fn();
      login.catch(settled);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      browserHadItsChance();
      await reopenHarnessLogin("claude");
      expect(child.spawnChild).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(9 * 60_000);
      expect(settled).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(60_000);
      await failed;
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not invent one login flow for multi-provider harnesses", async () => {
    await expect(loginHarness("opencode")).rejects.toThrow(
      "does not offer a single browser sign-in flow",
    );
    expect(child.spawnChild).not.toHaveBeenCalled();
  });
});

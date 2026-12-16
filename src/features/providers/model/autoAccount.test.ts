// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import { errorRateLimits, fetchingRateLimits, idleRateLimits, unavailableRateLimits } from "./rateLimits";
import { clearCachedRateLimits, setCachedRateLimits } from "./rateLimitsCache";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
  selectProviderAccount,
  selectedProviderAccountId,
} from "./providerAccounts";
import {
  SMOKE_ACCOUNTS_KEY,
  accountStartError,
  autoAccountPick,
  harnessQuotaUntil,
  resolveRequestedAccount,
  setAutoAccount,
} from "./autoAccount";

beforeEach(() => {
  localStorage.clear();
  clearCachedRateLimits();
});

function seedClaudeTwoAccounts(label = "cx") {
  saveProviderAccount({
    id: "account-cx-1",
    provider: "claude",
    label,
  });
  localStorage.setItem(
    SMOKE_ACCOUNTS_KEY,
    JSON.stringify({
      "claude:default": {
        plan: "Ultra",
        email: "clupaio4@gmail.com",
        headroom: 60,
      },
      "claude:account-cx-1": {
        plan: "Pro",
        email: "limbusamaka@gmail.com",
        headroom: 80,
      },
    }),
  );
}

describe("resolveRequestedAccount", () => {
  it("marks a provider unavailable when every login is blocked, but not when usage is unknown", () => {
    const cwd = "/personal";
    saveProviderAccount({ id: "client", provider: "codex", label: "codex-3" });
    expect(harnessQuotaUntil("codex", Date.now(), cwd)).toBeUndefined();
    setCachedRateLimits("codex", "default", unavailableRateLimits("codex", "Codex not signed in"));
    expect(harnessQuotaUntil("codex", Date.now(), cwd)).toBeNull();
    expect(harnessQuotaUntil("codex", Date.now(), "/Users/test/Documents/projects/upwork/panoptic")).toBeUndefined();
  });

  it("rejects a pinned or selected client login when Auto has no eligible account", () => {
    const cwd = "/Users/test/Documents/projects/panoptic-demo";
    saveProviderAccount({ id: "client", provider: "codex", label: "codex-3" });
    selectProviderAccount("codex", cwd, "client");
    setCachedRateLimits("codex", "default", unavailableRateLimits("codex", "Codex not signed in"));
    const id = autoAccountPick("codex", "lead", [], cwd)?.id ?? selectedProviderAccountId("codex", cwd);
    expect(id).toBe("client");
    expect(accountStartError("codex", id, cwd)).toContain("only for Panoptic projects");
    expect(accountStartError("codex", id, "/Users/test/Documents/projects/upwork/panoptic")).toBeUndefined();
  });

  it("skips a signed-out login even when the working account has only 10% left", () => {
    saveProviderAccount({ id: "work", provider: "codex", label: "Work" });
    setCachedRateLimits("codex", "work", {
      ...idleRateLimits("codex"),
      status: "ok",
      session: { usedPercent: 90, windowMinutes: 300, resetsAt: null },
    });
    const pick = () => resolveRequestedAccount({ provider: "codex", role: "lead" })?.id;
    const signedOut = unavailableRateLimits("codex", "Codex not signed in");
    setCachedRateLimits("codex", "default", signedOut);
    expect(pick()).toBe("work");
    setCachedRateLimits("codex", "default", fetchingRateLimits("codex", signedOut));
    expect(pick()).toBe("work");
    setCachedRateLimits("codex", "default", errorRateLimits("codex", "Usage request timed out"));
    expect(pick()).toBe("default");
    setCachedRateLimits("codex", "default", unavailableRateLimits("codex", "No Codex usage data"));
    expect(pick()).toBe("default");
  });

  it("includes the client seat for implicit Auto only in a Panoptic project", () => {
    saveProviderAccount({ id: "client", provider: "codex", label: "codex-3" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "codex:default": { headroom: 0 },
      "codex:client": { headroom: 80 },
    }));
    const pick = (cwd: string) =>
      resolveRequestedAccount({ provider: "codex", role: "worker", cwd })?.id;
    expect(pick("/Users/test/Documents/projects/upwork/panoptic-worktrees/fix")).toBe("client");
    expect(pick("/Users/test/Documents/projects/panoptic-demo")).toBe("default");
  });

  it("picks worker plan on Auto by default when multiple accounts exist", () => {
    seedClaudeTwoAccounts();
    const resolved = resolveRequestedAccount({
      provider: "claude",
      role: "worker",
    });
    expect(resolved).toMatchObject({
      id: "account-cx-1",
      label: "cx",
      pick: { chip: "Pro · worker" },
    });
  });

  it("picks lead plan when role is lead", () => {
    seedClaudeTwoAccounts();
    const resolved = resolveRequestedAccount({
      provider: "claude",
      role: "lead",
    });
    expect(resolved).toMatchObject({
      id: DEFAULT_PROVIDER_ACCOUNT_ID,
      pick: { chip: "Ultra · lead" },
    });
  });

  it("returns null when omitted and Auto is off, but explicit auto still picks", () => {
    seedClaudeTwoAccounts();
    setAutoAccount("claude", false);
    expect(
      resolveRequestedAccount({ provider: "claude", role: "worker" }),
    ).toBeNull();
    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "auto",
        role: "worker",
      }),
    ).toMatchObject({ id: "account-cx-1" });
  });

  it("matches exact ID, case-insensitive label, email, main, and cx alias", () => {
    seedClaudeTwoAccounts("Second Login");
    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "account-cx-1",
        role: "worker",
      }),
    ).toEqual({ id: "account-cx-1", label: "Second Login" });

    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "second login",
        role: "worker",
      }),
    ).toEqual({ id: "account-cx-1", label: "Second Login" });

    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "LIMBUSAMAKA@gmail.com",
        role: "worker",
      }),
    ).toEqual({ id: "account-cx-1", label: "Second Login" });

    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "main",
        role: "worker",
      }),
    ).toMatchObject({ id: DEFAULT_PROVIDER_ACCOUNT_ID });

    // Even when the sole non-default Claude account is not literally named "cx"
    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "cx",
        role: "worker",
      }),
    ).toEqual({ id: "account-cx-1", label: "Second Login" });
  });

  it("supports 'other' by excluding the calling session's account", () => {
    seedClaudeTwoAccounts();
    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "other",
        role: "worker",
        sourceAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      }),
    ).toMatchObject({ id: "account-cx-1" });

    expect(
      resolveRequestedAccount({
        provider: "claude",
        requested: "other",
        role: "worker",
        sourceAccountId: "account-cx-1",
      }),
    ).toMatchObject({ id: DEFAULT_PROVIDER_ACCOUNT_ID });
  });

  it("rejects ambiguous cx / labels and missing other accounts", () => {
    expect(() =>
      resolveRequestedAccount({
        provider: "claude",
        requested: "other",
        role: "worker",
        sourceAccountId: DEFAULT_PROVIDER_ACCOUNT_ID,
      }),
    ).toThrow("No other claude account is configured");

    expect(() =>
      resolveRequestedAccount({
        provider: "claude",
        requested: "cx",
        role: "worker",
      }),
    ).toThrow("No second Claude account is configured");

    saveProviderAccount({ id: "account-1", provider: "claude", label: "Work" });
    saveProviderAccount({ id: "account-2", provider: "claude", label: "Work" });

    expect(() =>
      resolveRequestedAccount({
        provider: "claude",
        requested: "work",
        role: "worker",
      }),
    ).toThrow('Multiple claude accounts share label "work"');

    expect(() =>
      resolveRequestedAccount({
        provider: "claude",
        requested: "cx",
        role: "worker",
      }),
    ).toThrow("Multiple non-default Claude accounts exist");

    expect(() =>
      resolveRequestedAccount({
        provider: "claude",
        requested: "nonexistent",
        role: "worker",
      }),
    ).toThrow('Unknown claude account "nonexistent"');
  });
});

// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from "vitest";
import {
  DEFAULT_PROVIDER_ACCOUNT_ID,
  saveProviderAccount,
} from "./providerAccounts";
import {
  SMOKE_ACCOUNTS_KEY,
  resolveRequestedAccount,
  setAutoAccount,
} from "./autoAccount";

beforeEach(() => {
  localStorage.clear();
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

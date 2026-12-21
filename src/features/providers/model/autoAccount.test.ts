// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as identity from "./providerAccountIdentity";
import { windowRouting } from "./routingMeters";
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
  accountCandidates,
  accountStartError,
  autoAccountPick,
  harnessQuotaUntil,
  primeAccountCandidates,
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
  it("keeps stale headroom for the lead pick without burning", async () => {
    const now = Date.now();
    saveProviderAccount({ provider: "claude", id: "work", label: "Work" });
    const plans = vi.spyOn(identity, "readProviderAccountIdentity").mockImplementation(
      async (_, id) => ({ plan: id === "default" ? "Max 20x" : "Pro" }),
    );
    try {
      for (const [id, usedPercent] of [["default", 95], ["work", 20]] as const) {
        const limits = { ...idleRateLimits("claude"), updatedAt: now - 2 * 3_600_000,
          weekly: { usedPercent, windowMinutes: 10_080, resetsAt: now + 3_600_000 } };
        setCachedRateLimits("claude", id, errorRateLimits("claude", "offline", limits));
      }
      await primeAccountCandidates(["claude"]);
      expect(autoAccountPick("claude", "lead")?.id).toBe("work");
      expect(accountCandidates("claude", now).map((c) => [c.headroom, c.burnUntil]))
        .toEqual([[5, undefined], [80, undefined]]);
    } finally {
      plans.mockRestore();
    }
  });

  it("keeps reviews on the default unless Auto picks a burning account", () => {
    seedClaudeTwoAccounts();
    const review = () => autoAccountPick("claude", "review", [], "/p");
    expect(review()).toBeNull();
    const seed = JSON.parse(localStorage.getItem(SMOKE_ACCOUNTS_KEY)!);
    Object.assign(seed["claude:account-cx-1"], { usedPercent: 20, windowMinutes: 10_080, resetsAt: "+12h" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify(seed));
    expect(review()?.id).toBe("account-cx-1");
    setAutoAccount("claude", false);
    expect(review()).toBeNull();
  });

  it("moves a review off a login that is out, only when Auto is on", () => {
    seedClaudeTwoAccounts();
    const seed = JSON.parse(localStorage.getItem(SMOKE_ACCOUNTS_KEY)!);
    seed["claude:default"].headroom = 0;
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify(seed));
    const review = () => autoAccountPick("claude", "review", [], "/p");
    expect(review()?.id).toBe("account-cx-1");
    setAutoAccount("claude", false);
    expect(review()).toBeNull();
  });

  it("only promotes the selected login with Auto off", () => {
    seedClaudeTwoAccounts();
    const seed = JSON.parse(localStorage.getItem(SMOKE_ACCOUNTS_KEY)!);
    Object.assign(seed["claude:account-cx-1"], { usedPercent: 20, windowMinutes: 10_080, resetsAt: "+12h" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify(seed));
    setAutoAccount("claude", false);
    expect(windowRouting("/p").stateOf("claude").burn).toBe(false);
    selectProviderAccount("claude", "/p", "account-cx-1");
    expect(windowRouting("/p").stateOf("claude").burn).toBe(true);
    expect(windowRouting("/p", Date.now(), undefined, undefined, { review: true }).stateOf("claude").burn).toBe(false);
    setAutoAccount("claude", true);
    expect(windowRouting("/other").stateOf("claude").burn).toBe(true);
  });

  it("does not promote a burn the Auto picker skips for low headroom", () => {
    seedClaudeTwoAccounts();
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": { usedPercent: 30 },
      "claude:account-cx-1": { usedPercent: 88, windowMinutes: 10_080, resetsAt: "+1h" },
    }));
    expect(autoAccountPick("claude", "worker")?.id).toBe("default");
    expect(windowRouting("/p").stateOf("claude").burn).toBe(false);
  });

  it("keeps an account in reserve when another login can still run", () => {
    seedClaudeTwoAccounts();
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": { plan: "Ultra", usedPercent: 10 },
      "claude:account-cx-1": { plan: "Pro", usedPercent: 60 },
    }));
    const candidates = accountCandidates("claude", Date.now(), "/p", {
      burn: { enabled: true, hours: 36, minLeft: 10 }, pace: true, reserve: { claude: { keep: 50 } },
    });
    expect(candidates.find((c) => c.id === "account-cx-1")?.blocked).toBe(true);
    expect(candidates.find((c) => c.id === "default")?.blocked).toBeFalsy();
  });

  it("uses the seeded long window for a worker even when the tightest window has less left", () => {
    seedClaudeTwoAccounts();
    const seed = JSON.parse(localStorage.getItem(SMOKE_ACCOUNTS_KEY)!);
    Object.assign(seed["claude:default"], {
      usedPercent: 57, headroom: 20, windowMinutes: 10_080, resetsAt: "+840m",
    });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify(seed));
    expect(accountCandidates("claude", 1000)[0].burnUntil).toBe(1000 + 840 * 60_000);
    expect(autoAccountPick("claude", "worker")?.reason).toBe("Auto picked Ultra: 43% left and it resets in 14h.");
  });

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

it("scores the asking session's own login in the window when Auto is off", () => {
  const now = Date.now();
  const hour = 3_600_000;
  const limits = (resetsAt: number) => ({
    ...idleRateLimits("claude"), updatedAt: now, status: "ok" as const,
    weekly: { usedPercent: 40, resetsAt, windowMinutes: 10_080 },
  });
  saveProviderAccount({ id: "account-work-1", provider: "claude", label: "work" });
  setAutoAccount("claude", false);
  setCachedRateLimits("claude", DEFAULT_PROVIDER_ACCOUNT_ID, limits(now + 5 * hour));
  setCachedRateLimits("claude", "account-work-1", limits(now + 100 * hour));
  const burn = (source?: { harness: "claude" | "codex"; providerAccountId?: string }) =>
    windowRouting("/p", now, undefined, undefined, { source }).stateOf("claude").burn;
  // The project's selected login is the default one, which resets in five hours.
  expect(burn()).toBe(true);
  // A session on the other login is scored on that login, as the engine does.
  expect(burn({ harness: "claude", providerAccountId: "account-work-1" })).toBe(false);
  expect(burn({ harness: "codex", providerAccountId: "account-work-1" })).toBe(true);
});

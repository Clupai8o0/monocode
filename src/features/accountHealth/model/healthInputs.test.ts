// @vitest-environment happy-dom
import { invoke } from "@tauri-apps/api/core";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadOperatorPolicy, operatorPolicyError, subscribeOperatorPolicyError,
} from "../../agent-app/data/operatorPolicyStore";
import { MODEL_ROLES } from "../../orchestration/model/modelRoles";
import { accountReadings, primeAccountCandidates, SMOKE_ACCOUNTS_KEY } from "../../providers/model/autoAccount";
import { clearCursorUsageCache, loadCursorUsage } from "../../providers/model/cursorUsage";
import { loadHarnessUsage, setHarnessUsageFetchers } from "../../providers/model/harnessUsage";
import { saveProviderAccount } from "../../providers/model/providerAccounts";
import { idleRateLimits, providerSignedOut, signedOutText } from "../../providers/model/rateLimits";
import { clearCachedRateLimits, setCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { evaluateHealth } from "./accountHealth";
import { gatherHealthInputs, smokeHealth } from "./healthInputs";

const installed = vi.hoisted(() => new Set<string>());
const probe = vi.hoisted(() => ({ done: true }));
vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => installed.has(id),
}));
vi.mock("../../../integrations/harness/core/availabilityState", () => ({
  isHarnessAvailable: (id: string) => installed.has(id),
  hasProbedHarnessAvailability: () => probe.done,
  subscribeHarnessAvailability: () => () => {},
}));
vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

async function policy(data: unknown) {
  vi.mocked(invoke).mockResolvedValueOnce(JSON.stringify(data));
  await loadOperatorPolicy({ fresh: true });
  vi.mocked(invoke).mockClear();
}

beforeEach(async () => {
  vi.mocked(invoke).mockReset();
  await policy({});
});
afterEach(() => {
  installed.clear();
  localStorage.clear();
  clearCachedRateLimits();
  clearCursorUsageCache();
});

describe("health inputs", () => {
  it("uses one sign-out test for all meters and leaves transient failures alone", () => {
    for (const message of [
      "not logged in", "Log in again", "login required", "Unauthenticated", "sign-in expired", "OpenRouter returned 401",
    ]) {
      expect(signedOutText(message)).toBe(true);
      expect(providerSignedOut({ ...idleRateLimits("devin"), error: message })).toBe(true);
    }
    expect(signedOutText("usage updates after your next Claude message")).toBe(false);
    expect(signedOutText("request timed out")).toBe(false);
    // What the Claude usage read says when the Keychain is locked or the file cannot be read.
    expect(signedOutText("Claude's saved login could not be read")).toBe(false);
    expect(signedOutText("OpenRouter returned 429")).toBe(false);
    expect(signedOutText("OpenRouter returned 4012")).toBe(false);
  });

  it("reads account and setup seeds without invoking native commands", async () => {
    saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({
      "claude:default": { signedOut: true }, "claude:work": { signInEndsAt: "+2h" },
      "codex:meter-client": { signedOut: true },
    }));
    localStorage.setItem("monocode.smoke.health", JSON.stringify({
      folders: { "claude:work": "brokenLink" }, policyError: "invalid rules", everySeconds: 2,
    }));
    const inputs = await gatherHealthInputs(72, [], 500);
    expect(smokeHealth()?.everySeconds).toBe(2);
    expect(inputs.policyError?.message).toBe("invalid rules");
    expect(accountReadings("claude")[0].blocked).toBe(true);
    expect(evaluateHealth(inputs, 500).map((issue) => issue.id)).toEqual([
      "setup:folder:claude:work", "setup:policy", "signedOut:claude:default",
      "signedOut:codex:meter-client", "expiring:claude:work",
    ]);
    expect(inputs.logins.find((row) => row.accountId === "work")?.endsAt).toBe(7_200_500);
    expect(invoke).not.toHaveBeenCalled();
  });

  it("checks named and meter-only logins, joins folder labels and keeps a refresh-token deadline", async () => {
    saveProviderAccount({ id: "work", provider: "claude", label: "Work" });
    setCachedRateLimits("codex", "meter-other", { ...idleRateLimits("codex"), status: "ok" });
    vi.mocked(invoke).mockImplementation(async (name) => name === "provider_account_folders"
      ? [{ provider: "claude", id: "work", state: "missing", path: "/file" }]
      : { state: "present", renewable: true, endsAtMs: 50_000 });
    const inputs = await gatherHealthInputs();
    expect(invoke).toHaveBeenCalledWith("provider_credential_status", { provider: "codex", accountId: "meter-other" });
    expect(invoke).toHaveBeenCalledWith("provider_account_folders", { accounts: [
      { provider: "claude", id: "work" }, { provider: "codex", id: "meter-other" },
    ] });
    expect(inputs.folders[0]).toMatchObject({ label: "Work", path: "/file", state: "missing" });
    expect(inputs.logins.find((row) => row.accountId === "meter-other")).toMatchObject({ usage: "ok", endsAt: 50_000 });
  });

  it("treats failed native calls as unknown and omits folder rows", async () => {
    saveProviderAccount({ id: "work", provider: "codex", label: "Work" });
    vi.mocked(invoke).mockImplementation(async (name) => {
      if (name === "operator_policy_load") return null;
      throw new Error("unavailable");
    });
    const inputs = await gatherHealthInputs();
    expect(inputs.logins).toHaveLength(3);
    expect(inputs.logins.every((row) => row.credential === "unknown")).toBe(true);
    expect(inputs.folders).toEqual([]);
    expect(evaluateHealth(inputs, Date.now())).toEqual([]);
  });

  it("checks installed role choices across global and project tables, never reserve alone", async () => {
    for (const id of ["cursor", "grok", "opencode", "devin"]) installed.add(id);
    const empty = Object.fromEntries(MODEL_ROLES.map((role) => [role, []]));
    await policy({
      models: { ...empty, lead: [{ harness: "devin", model: "a" }, { harness: "antigravity", model: "b" }] },
      projects: { "/p": { models: { tests: [{ harness: "grok", model: "c", weight: 0 }] } } },
    });
    setCachedRateLimits("devin", "default", { ...idleRateLimits("devin"), status: "error", error: "login required" });
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    const inputs = await gatherHealthInputs();
    expect(inputs.logins.map((login) => login.harness).sort()).toEqual(["claude", "codex", "devin", "grok"]);
    expect(inputs.missingHarnesses).toEqual(["antigravity"]);
    expect(inputs.logins.find((row) => row.harness === "devin")?.usage).toBe("signedOut");
  });

  it("calls nothing \"not installed\" before the install check has answered", async () => {
    await policy({ models: { lead: [{ harness: "grok", model: "x" }] } });
    vi.mocked(invoke).mockResolvedValue({ state: "unknown" });
    probe.done = false;
    try {
      expect((await gatherHealthInputs()).missingHarnesses).toEqual([]);
      probe.done = true;
      expect((await gatherHealthInputs()).missingHarnesses).toEqual(["grok"]);
    } finally {
      probe.done = true;
    }
  });

  it("uses the latest failed read before an older successful reading", async () => {
    installed.add("grok");
    installed.add("cursor");
    await policy({ models: { lead: [{ harness: "grok", model: "x" }, { harness: "cursor", model: "y" }] } });
    setHarnessUsageFetchers({ grok: async () => '{"used_percent":1}' });
    await loadHarnessUsage("grok", true);
    vi.mocked(invoke).mockResolvedValueOnce({ status: "ok", body: '{"planUsage":{"autoPercentUsed":1}}' });
    await loadCursorUsage(true);
    setHarnessUsageFetchers({ grok: async () => { throw new Error("not logged in"); } });
    await loadHarnessUsage("grok", true);
    vi.mocked(invoke).mockRejectedValueOnce(new Error("timeout"));
    await loadCursorUsage(true);
    vi.mocked(invoke).mockResolvedValue({ state: "present" });
    const { logins } = await gatherHealthInputs();
    expect(logins.find((row) => row.harness === "grok")?.usage).toBe("signedOut");
    expect(logins.find((row) => row.harness === "cursor")?.usage).toBe("unknown");
  });

  it("publishes a bad policy load and clears the error on a good load", async () => {
    const listener = vi.fn();
    const stop = subscribeOperatorPolicyError(listener);
    const file = (text: string | null) => vi.mocked(invoke).mockImplementation(
      async (name) => (name === "operator_policy_load" ? text : { state: "unknown" }),
    );
    file('{"version":2}');
    await expect(loadOperatorPolicy({ fresh: true })).rejects.toThrow("version");
    expect((await gatherHealthInputs()).policyError).toMatchObject({
      path: "operator-policy.json", message: expect.stringContaining("version"),
    });
    expect(listener).toHaveBeenCalledTimes(1);
    // Fixed outside the app: the next check reads the file again, so the reminder stops.
    file(null);
    expect((await gatherHealthInputs()).policyError).toBeUndefined();
    expect(operatorPolicyError()).toBeUndefined();
    // And broken outside the app after a good start.
    file("{");
    expect((await gatherHealthInputs()).policyError).toMatchObject({ path: "operator-policy.json" });
    await policy({});
    expect(operatorPolicyError()).toBeUndefined();
    expect(listener).toHaveBeenCalledTimes(4);
    stop();
  });

  it("finds a meter-only seat at account startup before the usage panel has opened", async () => {
    setCachedRateLimits("codex", "default", idleRateLimits("codex"));
    vi.mocked(invoke).mockImplementation(async (name) => name === "meter_accounts"
      ? [{ provider: "codex", id: "meter-client", home: "~/.client" }] : null);
    await primeAccountCandidates(["codex"]);
    vi.mocked(invoke).mockClear();
    const { logins } = await gatherHealthInputs();
    expect(logins.map((l) => l.accountId)).toContain("meter-client");
    expect(invoke).not.toHaveBeenCalledWith("meter_accounts");
    expect(accountReadings("codex").map((l) => l.id)).toEqual(["default"]);
  });
});

import { invoke } from "@tauri-apps/api/core";
import { hasProbedHarnessAvailability, isHarnessAvailable } from "../../../integrations/harness/core/availabilityState";
import { redactSecrets } from "../../../shared/lib/redactSecrets";
import { cachedOperatorPolicy, loadOperatorPolicy, operatorPolicyError } from "../../agent-app/data/operatorPolicyStore";
import { installedModelChoices } from "../../orchestration/model/modelAvailability";
import { defaultModelRoleTable, effectiveRoleList, MODEL_ROLES } from "../../orchestration/model/modelRoles";
import { cachedAccountEmail, cachedMeterIds, smokeAccounts, type SmokeAccount } from "../../providers/model/autoAccount";
import { getCursorUsage, lastCursorUsage } from "../../providers/model/cursorUsage";
import { getHarnessUsage, lastHarnessUsage } from "../../providers/model/harnessUsage";
import { providerAccounts, supportsAccountProfiles, supportsProviderAccounts } from "../../providers/model/providerAccounts";
import { providerSignedOut, signedOutText } from "../../providers/model/rateLimits";
import { getAllRateLimits, getCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { HARNESSES, type HarnessId } from "../../sessions/model/session";
import type { HealthFolder, HealthInputs, HealthLogin } from "./accountHealth";

type SmokeHealth = {
  folders?: Record<string, "missing" | "brokenLink">;
  policyError?: string;
  everySeconds?: number;
};

export function smokeHealth(): SmokeHealth | undefined {
  try {
    const raw = localStorage.getItem("monocode.smoke.health");
    if (raw) return JSON.parse(raw) ?? undefined;
  } catch {
    // Preview and engine contexts may have no storage.
  }
}

let failedSaves = 0;
let saveError: string | undefined;

export function recordSnapshotSave(error?: unknown) {
  if (error === undefined) {
    failedSaves = 0;
    saveError = undefined;
  } else if (++failedSaves >= 2) {
    saveError = redactSecrets(error instanceof Error ? error.message : String(error)) || "Save failed";
  }
}

export function snapshotError() {
  return saveError;
}

function roleHarnesses() {
  const policy = cachedOperatorPolicy();
  const defaults = defaultModelRoleTable(installedModelChoices());
  const routed = new Set<HarnessId>();
  // Weights live on the role entries. Routing reserves alone cannot select a harness.
  for (const role of MODEL_ROLES) {
    for (const row of effectiveRoleList(role, policy?.models, undefined, defaults)) routed.add(row.harness);
    for (const project of Object.values(policy?.projects ?? {})) {
      for (const row of project.models?.[role] ?? []) routed.add(row.harness);
    }
  }
  return routed;
}

function cachedUsage(harness: HarnessId, id: string): HealthLogin["usage"] {
  if (supportsProviderAccounts(harness)) {
    const limits = getCachedRateLimits(harness, id);
    return limits.status === "ok" ? "ok" : providerSignedOut(limits) ? "signedOut" : "unknown";
  }
  // last*Usage retains successful meters across failures. Authentication needs the newer failure.
  if (harness === "cursor") {
    const current = getCursorUsage();
    if ("message" in current) return signedOutText(current.message) ? "signedOut" : "unknown";
    return lastCursorUsage() ? "ok" : "unknown";
  }
  if (harness === "grok" || harness === "antigravity" || harness === "opencode") {
    const current = getHarnessUsage(harness);
    if (current.status === "error" || current.status === "none") {
      return signedOutText(current.note ?? "") ? "signedOut" : "unknown";
    }
    return lastHarnessUsage(harness) ? "ok" : "unknown";
  }
  return "unknown";
}

export function cachedLogin(
  harness: HarnessId, accountId: string, now: number, seeds = smokeAccounts(),
): HealthLogin {
  const seed = seeds?.[`${harness}:${accountId}`];
  const end = seed?.signInEndsAt;
  return {
    harness, accountId, single: true, label: "",
    usage: seeds ? seed ? seed.signedOut ? "signedOut" : "ok" : "unknown" : cachedUsage(harness, accountId),
    credential: "unknown",
    endsAt: end === "+2h" ? now + 7_200_000 : typeof end === "number" ? end : undefined,
  };
}

function profileLogins(now: number, seeds: Record<string, SmokeAccount> | null): HealthLogin[] {
  return (["claude", "codex"] as const).flatMap((provider) => {
    const accounts = providerAccounts(provider);
    // The All panel also meters Codex seats that cannot be picked for sessions.
    if (provider === "codex") {
      const meterIds = (seeds ? undefined : cachedMeterIds()) ?? Object.keys(seeds ?? getAllRateLimits())
        .filter((key) => key.startsWith("codex:meter-")).map((key) => key.slice("codex:".length));
      for (const id of meterIds) {
        if (!/^meter-[A-Za-z0-9_-]+$/.test(id)) continue;
        if (!accounts.some((account) => account.id === id)) accounts.push({ id, provider, label: id.slice(6) });
      }
    }
    return accounts.map(({ id, label }) => ({
      ...cachedLogin(provider, id, now, seeds), label, single: accounts.length === 1,
      email: cachedAccountEmail(provider, id) ?? undefined,
    }));
  });
}

type CredentialStatus = { state: HealthLogin["credential"]; endsAtMs?: number; renewable: boolean };

async function credential(login: HealthLogin): Promise<HealthLogin> {
  const { harness: provider, accountId } = login;
  if (!supportsAccountProfiles(provider) && provider !== "grok") return login;
  try {
    const result = await invoke<CredentialStatus>("provider_credential_status", { provider, accountId });
    // Native returns the refresh deadline for renewable logins, never the short-lived access expiry.
    return { ...login, credential: result.state, endsAt: result.endsAtMs ?? undefined };
  } catch {
    return login;
  }
}

async function folderRows(logins: HealthLogin[], smoke?: SmokeHealth): Promise<HealthFolder[]> {
  const accounts = logins.flatMap(({ harness, accountId }) =>
    supportsAccountProfiles(harness) && accountId !== "default" ? [{ provider: harness, id: accountId }] : []);
  if (!accounts.length) return [];
  try {
    const rows = smoke
      ? accounts.map(({ provider, id }) => ({
          provider, id, state: smoke.folders?.[`${provider}:${id}`] ?? "ok" as const,
          path: `provider-accounts/${provider}/${id}`,
        }))
      : await invoke<Omit<HealthFolder, "label">[]>("provider_account_folders", { accounts });
    return rows.map((row) => ({
      ...row, label: logins.find((l) => l.harness === row.provider && l.accountId === row.id)?.label ?? row.id,
    }));
  } catch {
    return [];
  }
}

/**
 * Before the install check has run, every harness reads as not installed. Its listeners are told just
 * before it is marked as run, so one installed harness also counts as an answer.
 */
function installKnown() {
  return hasProbedHarnessAvailability() || HARNESSES.some(isHarnessAvailable);
}

export async function gatherHealthInputs(warnHours = 72, previousOut: string[] = [], now = Date.now()): Promise<HealthInputs> {
  const seeds = smokeAccounts();
  // The policy file may have been fixed, or broken, outside the app since this window last read it.
  if (!seeds) await loadOperatorPolicy({ fresh: true }).catch(() => {});
  const rows = profileLogins(now, seeds);
  const routed = roleHarnesses();
  for (const harness of ["cursor", "grok", "antigravity", "devin", "opencode"] as const) {
    if (routed.has(harness) && isHarnessAvailable(harness)) rows.push(cachedLogin(harness, "default", now, seeds));
  }
  const smoke = seeds ? smokeHealth() ?? {} : undefined;
  const [logins, folders] = await Promise.all([
    seeds ? rows : Promise.all(rows.map(credential)), folderRows(rows, smoke),
  ]);
  const policyError = smoke
    ? smoke.policyError ? { path: "operator-policy.json", message: smoke.policyError } : undefined
    : operatorPolicyError();
  return {
    logins, folders, policyError, previousOut, warnHours, snapshotError: snapshotError(),
    missingHarnesses: installKnown() ? [...routed].filter((id) => !isHarnessAvailable(id)) : [],
  };
}

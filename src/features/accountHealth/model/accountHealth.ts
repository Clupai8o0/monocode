import type { HarnessId } from "../../sessions/model/session";

export type HealthKind = "signedOut" | "expiring" | "setup";
export type HealthFix =
  | { type: "signIn"; harness: HarnessId; accountId?: string }
  | { type: "settings"; section: "providers" | "models" | "agents" }
  | { type: "none" };

export type HealthIssue = {
  id: string;
  kind: HealthKind;
  severity: 2 | 1;
  harness?: HarnessId;
  accountId?: string;
  title: string;
  detail: string;
  fix: HealthFix;
  until?: number;
};

export type HealthLogin = {
  harness: HarnessId;
  accountId: string;
  label: string;
  single: boolean;
  usage: "ok" | "signedOut" | "unknown";
  credential: "present" | "absent" | "unknown";
  endsAt?: number;
  email?: string;
};

export type HealthFolder = {
  provider: "claude" | "codex";
  id: string;
  label: string;
  state: "ok" | "missing" | "brokenLink" | "notFolder";
  path: string;
};

export type HealthInputs = {
  logins: HealthLogin[];
  folders: HealthFolder[];
  policyError?: { path: string; message: string };
  missingHarnesses: HarnessId[];
  snapshotError?: string;
  warnHours: number;
  previousOut: string[];
};

const HOUR = 3_600_000;
const dayTime = new Intl.DateTimeFormat(undefined, { weekday: "short", hour: "numeric", minute: "2-digit" });
const names: Record<HarnessId, string> = {
  claude: "Claude", codex: "Codex", cursor: "Cursor", grok: "Grok", opencode: "OpenCode",
  pi: "Pi", omp: "omp", fx: "fx", hermes: "Hermes", antigravity: "Antigravity", devin: "Devin",
};

/** For text that leaves the window (the usage snapshot, `models.list`): the owner's own labels can hold an email. */
export function publicAccountLabel(label: string): string {
  return label.replace(/[^\s@()]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*/g, "•••");
}

export function healthDuration(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000));
  if (minutes >= 1440) {
    const days = Math.floor(minutes / 1440);
    return `in ${days} day${days === 1 ? "" : "s"}`;
  }
  if (minutes >= 60) return `in ${Math.floor(minutes / 60)} h`;
  return `in ${minutes} min`;
}

export function signInState(login: HealthLogin, now: number): "in" | "out" | "unknown" {
  if (login.endsAt != null && login.endsAt <= now) return "out";
  if (login.usage === "ok") return "in";
  if (login.usage === "signedOut" || login.credential === "absent") return "out";
  return "unknown";
}

export function evaluateHealth(inputs: HealthInputs, now: number): HealthIssue[] {
  const issues: HealthIssue[] = [];
  const sameLogin = new Map<string, { harness: HarnessId; accountId: string; label: string }[]>();
  const providers = { type: "settings", section: "providers" } as const;
  for (const login of inputs.logins) {
    const { harness, accountId, label, endsAt } = login;
    const state = signInState(login, now);
    const name = login.single ? names[harness] : `${names[harness]} (${label})`;
    const key = `${harness}:${accountId}`;
    const id = `signedOut:${key}`;
    const fix: HealthFix = { type: "signIn", harness, accountId };
    // No reading keeps an earlier sign-out, unless the sign-in is back on disk: a login whose usage can't be
    // read (an API key, a provider outage) would otherwise say "signed out" for good.
    const held = state === "unknown" && login.credential !== "present" && inputs.previousOut.includes(id);
    if (state === "out" || held) {
      issues.push({
        id, harness, accountId, fix, severity: 2, kind: "signedOut",
        title: `${name} is signed out`, detail: "Sign in again so work can run on it.",
      });
      continue;
    }
    if (endsAt != null && endsAt > now && endsAt <= now + inputs.warnHours * HOUR) {
      issues.push({
        id: `expiring:${key}`, harness, accountId, fix, severity: 1, kind: "expiring", until: endsAt,
        title: `${name} sign-in ends ${healthDuration(endsAt - now)}`,
        detail: `Use it or sign in again before ${dayTime.format(endsAt)}.`,
      });
    }
    const email = login.email?.trim().toLowerCase();
    if (state !== "in" || !email) continue;
    const group = sameLogin.get(`${harness}:${email}`) ?? [];
    group.push({ harness, accountId, label });
    sameLogin.set(`${harness}:${email}`, group);
  }
  for (const group of sameLogin.values()) {
    if (group.length < 2) continue;
    // Named by the two accounts, so the email itself is in no id. Sorted, so the id (and with it a mute)
    // stays the same when the accounts are put in another order.
    const [a, b] = [...group].sort((x, y) => (x.accountId < y.accountId ? -1 : 1));
    issues.push({
      id: `setup:duplicate:${a.harness}:${a.accountId}+${b.accountId}`,
      harness: a.harness, severity: 1, kind: "setup", fix: providers,
      title: `${names[a.harness]} accounts ${a.label} and ${b.label} are the same login`,
      detail: "Sign one of them in with a different login, or remove it.",
    });
  }
  for (const { provider, id, state, label, path } of inputs.folders) {
    if (id === "default" || state === "ok") continue;
    issues.push({
      id: `setup:folder:${provider}:${id}`, harness: provider, accountId: id, severity: 2, kind: "setup", fix: providers,
      title: `${label}'s account folder ${state === "brokenLink" ? "points nowhere" : "is missing"}`,
      detail: `Remove the account and add it again, or fix the link at ${path}.`,
    });
  }
  const { policyError, snapshotError } = inputs;
  if (policyError) {
    issues.push({
      id: "setup:policy", severity: 2, kind: "setup", fix: { type: "settings", section: "agents" },
      title: "The agent rules file can't be read",
      detail: `MonoCode is using the built-in rules. Fix or delete ${policyError.path}. ${policyError.message.slice(0, 120)}`,
    });
  }
  for (const harness of inputs.missingHarnesses) {
    issues.push({
      id: `setup:missing:${harness}`, harness, severity: 1, kind: "setup", fix: { type: "settings", section: "models" },
      title: `${names[harness]} is in your model roles but isn't installed`,
      detail: "Install it, or take it out of Settings, Models and roles.",
    });
  }
  if (snapshotError) {
    issues.push({
      id: "setup:snapshot", severity: 1, kind: "setup", fix: { type: "none" },
      title: "MonoCode can't save usage for agents",
      detail: `Model picks outside the window use old numbers. ${snapshotError}`,
    });
  }
  return issues.sort((a, b) => b.severity - a.severity || a.id.localeCompare(b.id));
}

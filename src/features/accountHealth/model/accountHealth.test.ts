import { describe, expect, it } from "vitest";
import { snapshotHealth } from "../../providers/model/harnessQuotaSnapshot";
import { evaluateHealth, healthDuration, signInState, type HealthInputs, type HealthLogin } from "./accountHealth";

const now = Date.UTC(2026, 11, 21, 12);
const hour = 3_600_000;
const work: HealthLogin = {
  harness: "claude", accountId: "work", label: "Work", single: false, usage: "unknown", credential: "unknown",
};
const evaluate = (patch: Partial<HealthInputs> = {}) => evaluateHealth({
  logins: [], folders: [], missingHarnesses: [], previousOut: [], warnHours: 72, ...patch,
}, now);

describe("account health", () => {
  it("uses expiry, usage, then missing credentials in that order", () => {
    const state = (patch: Partial<HealthLogin>) => signInState({ ...work, ...patch }, now);
    expect(state({ usage: "ok", credential: "absent" })).toBe("in");
    expect(state({ usage: "signedOut", credential: "present" })).toBe("out");
    expect(state({ credential: "absent" })).toBe("out");
    expect(state({ credential: "present" })).toBe("unknown");
    expect(state({})).toBe("unknown");
    expect(state({ usage: "ok", endsAt: now - 1 })).toBe("out");
    expect(state({ usage: "ok", endsAt: now })).toBe("out");
  });

  it("keeps an existing sign-out through an unknown read until a successful one", () => {
    const out = evaluate({ logins: [{ ...work, usage: "signedOut" }] });
    expect(out).toEqual([{
      id: "signedOut:claude:work", severity: 2, kind: "signedOut", harness: "claude", accountId: "work",
      title: "Claude (Work) is signed out", detail: "Sign in again so work can run on it.",
      fix: { type: "signIn", harness: "claude", accountId: "work" },
    }]);
    const previousOut = [out[0].id];
    expect(evaluate({ logins: [work] })).toEqual([]);
    expect(evaluate({ logins: [work], previousOut })).toEqual(out);
    expect(evaluate({ logins: [{ ...work, usage: "ok" }], previousOut })).toEqual([]);
    // The sign-in is back on disk and nothing says it is out: stop nagging.
    expect(evaluate({ logins: [{ ...work, credential: "present" }], previousOut })).toEqual([]);
    expect(evaluate({ logins: [{ ...work, credential: "present", usage: "signedOut" }], previousOut })).toEqual(out);
    expect(evaluate({ logins: [{ ...work, single: true, endsAt: now }] })[0].title).toBe("Claude is signed out");
  });

  it("warns only inside the open-start, closed-end window", () => {
    const check = (ms: number, usage: HealthLogin["usage"] = "unknown") =>
      evaluate({ logins: [{ ...work, usage, endsAt: now + ms }] });
    expect(check(0)[0].kind).toBe("signedOut");
    expect(check(1)[0].kind).toBe("expiring");
    expect(check(72 * hour, "ok")[0]).toMatchObject({
      id: "expiring:claude:work", severity: 1, kind: "expiring", until: now + 72 * hour,
      title: "Claude (Work) sign-in ends in 3 days", detail: expect.stringContaining("before "),
      fix: { type: "signIn", harness: "claude", accountId: "work" },
    });
    expect(check(72 * hour + 1)).toEqual([]);
    expect(check(hour, "signedOut").map((issue) => issue.kind)).toEqual(["signedOut"]);
    expect([48 * hour, 24 * hour, 5 * hour, 20 * 60_000].map(healthDuration))
      .toEqual(["in 2 days", "in 1 day", "in 5 h", "in 20 min"]);
  });

  it("reports only damaged named account folders and gives the path", () => {
    const folder = { provider: "codex" as const, id: "work", path: "/work", label: "Work" };
    for (const state of ["brokenLink", "missing", "notFolder"] as const) {
      expect(evaluate({ folders: [{ ...folder, state }] })[0]).toMatchObject({
        id: "setup:folder:codex:work", severity: 2, kind: "setup",
        title: state === "brokenLink" ? "Work's account folder points nowhere" : "Work's account folder is missing",
        detail: expect.stringContaining("/work"), fix: { type: "settings", section: "providers" },
      });
    }
    expect(evaluate({ folders: [{ ...folder, state: "ok" }, { ...folder, id: "default", state: "missing" }] })).toEqual([]);
  });

  it("groups duplicate signed-in accounts once per provider and normalized email", () => {
    const a = { ...work, email: "Test@example.org", usage: "ok" as const };
    const b = { ...a, accountId: "home", label: "Home", email: "test@example.org" };
    expect(evaluate({ logins: [a, b] })[0]).toMatchObject({
      id: "setup:duplicate:claude:home+work", severity: 1,
      title: "Claude accounts Home and Work are the same login",
      fix: { type: "settings", section: "providers" },
    });
    // The same id whatever order the accounts are in, so a mute holds. One issue for three on one login.
    expect(evaluate({ logins: [b, a] })[0].id).toBe("setup:duplicate:claude:home+work");
    const c = { ...a, accountId: "alt", label: "Alt" };
    expect(evaluate({ logins: [a, b, c] }).map((row) => row.id)).toEqual(["setup:duplicate:claude:alt+home"]);
    expect(evaluate({ logins: [a, { ...b, harness: "codex" }, { ...b, usage: "unknown" }] })).toEqual([]);
  });

  it("shows the owner's own labels in the window and hides an email in what leaves it", () => {
    const label = "Work me@example.org";
    const rows = evaluate({
      logins: [{ ...work, label, usage: "signedOut" }],
      folders: [{ provider: "claude", id: "work", label, path: "/work", state: "missing" }],
    });
    expect(rows.map((row) => row.title)).toEqual([
      "Work me@example.org's account folder is missing", "Claude (Work me@example.org) is signed out",
    ]);
    const shared = snapshotHealth(rows.map((row) => ({ ...row, muted: false })));
    expect(shared.map((row) => row.title)).toEqual([
      "Work •••'s account folder is missing", "Claude (Work •••) is signed out",
    ]);
    expect(JSON.stringify(shared)).not.toContain("me@example.org");
  });

  it("sorts blocked setup and login issues first, then by id, and limits the policy error", () => {
    const rows = evaluate({
      logins: [{ ...work, usage: "signedOut" }], snapshotError: "disk full",
      policyError: { path: "rules.json", message: "x".repeat(130) }, missingHarnesses: ["grok"],
    });
    expect(rows.map((row) => row.id)).toEqual(["setup:policy", "signedOut:claude:work", "setup:missing:grok", "setup:snapshot"]);
    expect(rows[0]).toMatchObject({
      severity: 2, title: "The agent rules file can't be read", fix: { type: "settings", section: "agents" },
      detail: "MonoCode is using the built-in rules. Fix or delete rules.json. " + "x".repeat(120),
    });
    expect(rows[2]).toMatchObject({
      severity: 1, title: "Grok is in your model roles but isn't installed", fix: { type: "settings", section: "models" },
    });
    expect(rows[3]).toMatchObject({ severity: 1, detail: expect.stringContaining("disk full"), fix: { type: "none" } });
    expect(evaluate()).toEqual([]);
  });

  it("averages less than 2 ms for twenty accounts and six harnesses", () => {
    const logins = Array.from({ length: 20 }, (_, i) => ({ ...work, accountId: String(i), endsAt: now + hour }));
    const missingHarnesses: HealthInputs["missingHarnesses"] = ["cursor", "grok", "antigravity", "devin", "opencode", "pi"];
    const start = performance.now();
    for (let i = 0; i < 200; i++) evaluate({ logins, missingHarnesses });
    expect((performance.now() - start) / 200).toBeLessThan(2);
  });
});

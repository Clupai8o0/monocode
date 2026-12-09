// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from "vitest";
import { harnessQuotaUntil, SMOKE_ACCOUNTS_KEY } from "./autoAccount";

afterEach(() => localStorage.clear());

describe("slot 8b: harnessQuotaUntil", () => {
  it("is out only when every account is at 0, until the first reset", () => {
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 0, resetsAt: 5_000 } }));
    expect(harnessQuotaUntil("codex", 1_000)).toBe(5_000);
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 0, resetsAt: "+30m" } }));
    expect(harnessQuotaUntil("codex", 1_000)).toBe(1_000 + 30 * 60_000);
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 0 } }));
    expect(harnessQuotaUntil("codex", 1_000)).toBeNull();
    localStorage.setItem(SMOKE_ACCOUNTS_KEY, JSON.stringify({ "codex:default": { headroom: 40 } }));
    expect(harnessQuotaUntil("codex", 1_000)).toBeUndefined();
    expect(harnessQuotaUntil("cursor", 1_000)).toBeUndefined();
  });
});

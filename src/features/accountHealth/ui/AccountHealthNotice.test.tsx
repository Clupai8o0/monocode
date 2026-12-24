// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loginHarness, reopenHarnessLogin } from "../../../integrations/harness/core/auth";
import {
  openNotificationSettings, probeNotificationPermission, requestNotificationPermission,
} from "../../notifications/model/notifications";
import { recheckHealth, snoozeIssues, useHealthIssues, type HealthRow } from "../model/healthStore";
import { AccountHealthNotice } from "./AccountHealthNotice";
import { HealthSignInProvider } from "./HealthActions";

vi.mock("../model/healthStore", () => ({
  useHealthIssues: vi.fn(), recheckHealth: vi.fn(), snoozeIssues: vi.fn(),
}));
vi.mock("../../../integrations/harness/core/auth", () => ({ loginHarness: vi.fn(), reopenHarnessLogin: vi.fn(async () => true), LOGIN_OPENING_MS: 5_000 }));
vi.mock("../../notifications/model/notifications", () => ({
  cachedNotificationPermission: () => "granted",
  probeNotificationPermission: vi.fn(),
  requestNotificationPermission: vi.fn(),
  openNotificationSettings: vi.fn(async () => {}),
}));

const issue: HealthRow = {
  id: "signedOut:claude:work", kind: "signedOut", severity: 2, muted: false, snoozed: false,
  title: "Claude (Work) is signed out", detail: "Sign in again so work can run on it.",
  fix: { type: "signIn", harness: "claude", accountId: "work" },
};
const open = vi.fn();
let root: Root;
const card = () => document.querySelector<HTMLElement>("[data-account-health-notice]");
function button(text: string) {
  return [...document.querySelectorAll("button")].find((el) => el.textContent === text)!;
}
async function render(rows: HealthRow[], onHeightChange?: (height: number) => void) {
  vi.mocked(useHealthIssues).mockReturnValue(rows);
  await act(async () => root.render(
    <HealthSignInProvider>
      <AccountHealthNotice bottomOffset={110} onHeightChange={onHeightChange} onOpenSettings={open} />
    </HealthSignInProvider>,
  ));
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.clearAllMocks();
  vi.mocked(probeNotificationPermission).mockResolvedValue("granted");
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("account health notice", () => {
  it("renders nothing without active issues", async () => {
    await render([]);
    expect(card()).toBeNull();
    await render([{ ...issue, muted: true }, { ...issue, snoozed: true }]);
    expect(card()).toBeNull();
  });

  it("shows the top issue, measures its stack slot and releases it after exit", async () => {
    vi.useFakeTimers();
    const measure = vi.fn();
    await render([issue], measure);
    expect(card()?.getAttribute("role")).toBe("status");
    expect(card()?.getAttribute("aria-label")).toContain("Needs fixing now");
    expect(card()?.style.bottom).toBe("110px");
    expect(card()?.querySelector("[data-health-issue]")?.textContent).toBe(issue.title);
    expect(card()?.textContent).toContain(issue.detail);
    expect(card()?.querySelector(".bg-red-400")?.getAttribute("aria-hidden")).toBe("true");
    expect(card()?.textContent).not.toContain("Turn on");
    expect(measure).toHaveBeenCalledOnce();
    await render([], measure);
    expect(card()?.inert).toBe(true);
    act(() => vi.advanceTimersByTime(160));
    expect(card()).toBeNull();
    expect(measure).toHaveBeenLastCalledWith(0);
  });

  it("removes the panel immediately for reduced motion", async () => {
    const media = window.matchMedia("(prefers-reduced-motion: reduce)");
    vi.spyOn(window, "matchMedia").mockReturnValue({ ...media, matches: true } as MediaQueryList);
    await render([issue]);
    await render([]);
    expect(card()).toBeNull();
  });

  it("lists three more titles and snoozes the entire active group, including the overflow", async () => {
    const rows = Array.from({ length: 6 }, (_, i) => ({ ...issue, id: String(i), title: `Title ${i}` }));
    await render([...rows, { ...issue, muted: true }]);
    expect([...card()!.querySelectorAll("[data-health-issue]")].map((el) => el.textContent))
      .toEqual(["Title 0", "Title 1", "Title 2", "Title 3"]);
    expect(card()?.textContent).toContain("and 2 more");
    act(() => button("Later").click());
    expect(snoozeIssues).toHaveBeenCalledWith(rows.map(({ id }) => id), expect.any(Number));
  });

  it("forces only the selected login to refresh even if the dialog was closed", async () => {
    let finish!: () => void;
    vi.mocked(loginHarness).mockReturnValue(new Promise<void>((resolve) => { finish = resolve; }));
    await render([issue]);
    act(() => button("Sign in").click());
    act(() => button("Sign in to Claude Code").click());
    expect(loginHarness).toHaveBeenCalledWith("claude", "work");
    act(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!.click());
    expect(button("Later").disabled).toBe(true);
    expect(button("Sign in")).toBeUndefined();
    act(() => button("Browser didn’t open? Try again").click());
    expect(reopenHarnessLogin).toHaveBeenCalledExactlyOnceWith("claude", "work");
    expect(recheckHealth).not.toHaveBeenCalled();
    await act(async () => finish());
    expect(recheckHealth).toHaveBeenCalledWith({ force: true, login: { harness: "claude", accountId: "work" } });
    expect(button("Later").disabled).toBe(false);
    expect(button("Sign in").disabled).toBe(false);
  });

  it.each(["models", "agents", "providers"] as const)("opens %s for a setup issue", async (section) => {
    await render([{ ...issue, severity: 1, fix: { type: "settings", section } }]);
    expect(card()?.getAttribute("aria-label")).toContain("Needs attention soon");
    expect(card()?.querySelector(".bg-amber-400")).toBeTruthy();
    act(() => button("Open Settings").click());
    expect(open).toHaveBeenCalledWith(section);
  });

  it("offers Providers instead of launching an unsupported sign-in", async () => {
    await render([{ ...issue, fix: { type: "signIn", harness: "opencode" } }]);
    expect(button("Sign in")).toBeUndefined();
    act(() => button("Open Settings").click());
    expect(open).toHaveBeenCalledWith("providers");
  });

  it("leaves just Later for an issue without a fix", async () => {
    await render([{ ...issue, fix: { type: "none" } }]);
    expect(card()?.querySelectorAll("button")).toHaveLength(1);
    expect(button("Later")).toBeDefined();
  });

  it("requests permission and sends a denied request to OS settings, then checks on return", async () => {
    vi.mocked(probeNotificationPermission).mockResolvedValueOnce("prompt");
    vi.mocked(requestNotificationPermission).mockResolvedValue("denied");
    await render([issue]);
    expect(card()?.textContent).toContain("Banners are off, so this only shows here.");
    await act(async () => button("Turn on").click());
    expect(requestNotificationPermission).toHaveBeenCalledOnce();
    expect(openNotificationSettings).toHaveBeenCalledOnce();
    await act(async () => { window.dispatchEvent(new Event("focus")); });
    expect(button("Turn on")).toBeUndefined();
  });
});

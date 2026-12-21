// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { accountHealthControls } from "../../settings/ui/SettingsView";
import { loadHealthSettings, recheckHealth } from "../model/healthStore";
import { AccountHealthSettings } from "./AccountHealthSettings";
import { AccountHealthNotice } from "./AccountHealthNotice";
import { HealthSignInProvider } from "./HealthActions";

vi.mock("@tauri-apps/api/core", () => ({
  invoke: vi.fn(async () => undefined), convertFileSrc: (path: string) => path,
}));

let root: Root;
let container: HTMLDivElement;
const open = vi.fn();

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  localStorage.clear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  localStorage.clear();
  vi.unstubAllGlobals();
});

async function render(signedOut = false) {
  localStorage.setItem("monocode.smoke.accounts", JSON.stringify({ "claude:default": { signedOut } }));
  await recheckHealth();
  await act(async () => root.render(
    <HealthSignInProvider>
      <AccountHealthSettings {...accountHealthControls} onOpenSettings={open} />
      <AccountHealthNotice onOpenSettings={open} />
    </HealthSignInProvider>,
  ));
}

function click(text: string) {
  const button = [...document.querySelectorAll("button")].find((el) => el.textContent === text);
  expect(button, text).toBeDefined();
  act(() => button!.click());
}

describe("account reminders", () => {
  it("shows the all-clear message", async () => {
    await render();
    expect(container.querySelector("h2")?.textContent).toBe("Account reminders");
    expect(container.textContent).toContain("Every account is signed in and set up.");
    expect(container.querySelector("[data-health-issue]")).toBeNull();
  });

  it("saves the banner switch, interval and warning horizon", async () => {
    await render();
    const toggle = container.querySelector<HTMLButtonElement>(`[aria-label="Remind me until it's fixed"]`)!;
    expect(toggle.getAttribute("aria-checked")).toBe("true");
    act(() => toggle.click());
    click("30 min");
    click("1 h");
    click("3 days");
    click("7 days");
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    expect(JSON.parse(localStorage.getItem("monocode.accountHealth.v1")!))
      .toMatchObject({ remind: false, everyMinutes: 60, warnHours: 168 });
  });

  it("disables the notice while signing in from Settings", async () => {
    await render(true);
    const notice = document.querySelector("[data-account-health-notice]")!;
    const controls = [...notice.querySelectorAll("button")].filter((el) => el.textContent !== "Turn on");
    expect(controls.map((el) => el.textContent)).toEqual(["Later", "Sign in"]);
    act(() => container.querySelector<HTMLButtonElement>(".settings-row:has([data-health-issue]) button")!.click());
    expect(document.querySelectorAll('[role="dialog"]')).toHaveLength(1);
    expect(controls.every((el) => el.disabled)).toBe(true);
    act(() => document.querySelector<HTMLButtonElement>('[role="dialog"] button[aria-label="Close"]')!.click());
    expect(controls.every((el) => !el.disabled)).toBe(true);
  });

  it("keeps a muted issue and its fix in the list and allows unmuting", async () => {
    await render(true);
    expect(container.textContent).toContain("Claude is signed out");
    expect(container.textContent).toContain("Sign in again so work can run on it.");
    click("Mute");
    expect(loadHealthSettings().muted).toEqual(["signedOut:claude:default"]);
    expect(container.querySelector("[data-health-issue]")?.parentElement?.classList.contains("text-content/50")).toBe(true);
    expect(container.textContent).toContain("Sign in");
    click("Unmute");
    expect(loadHealthSettings().muted).toEqual([]);
    expect(container.textContent).toContain("Mute");
  });
});

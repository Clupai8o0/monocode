// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const auth = vi.hoisted(() => ({
  loginHarness: vi.fn<(_harness: string, _accountId?: string) => Promise<void>>(),
  reopenHarnessLogin: vi.fn(async () => true),
}));

vi.mock("../../../integrations/harness/core/auth", () => ({
  loginHarness: auth.loginHarness,
  reopenHarnessLogin: auth.reopenHarnessLogin,
  LOGIN_OPENING_MS: 5_000,
}));

import { ProviderSignInDialog } from "./ProviderSignInDialog";

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  auth.loginHarness.mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function button(label: string): HTMLButtonElement {
  const result = [
    ...document.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    (item) => (item.getAttribute("aria-label") ?? item.textContent) === label,
  );
  expect(result, label).toBeDefined();
  return result!;
}

describe("ProviderSignInDialog", () => {
  it("launches provider login and offers a clear continuation state", async () => {
    const close = vi.fn();
    auth.loginHarness.mockResolvedValue();
    act(() =>
      root.render(
        createElement(ProviderSignInDialog, {
          harness: "grok",
          onClose: close,
        }),
      ),
    );

    const dialog = document.querySelector('[role="dialog"]');
    expect(dialog?.textContent).toContain("Authentication required");
    expect(dialog?.textContent).toContain("Sign in to Grok Build");
    expect(dialog?.querySelector(".size-9")).not.toBeNull();

    await act(async () => button("Sign in to Grok Build").click());
    expect(auth.loginHarness).toHaveBeenCalledWith("grok", undefined);
    expect(dialog?.textContent).toContain("Signed in to Grok Build");

    act(() => button("Continue").click());
    expect(close).toHaveBeenCalledOnce();
  });

  it("reports success for the selected account only after login finishes", async () => {
    const signedIn = vi.fn();
    const login = Promise.withResolvers<void>();
    auth.loginHarness.mockReturnValue(login.promise);
    act(() => root.render(createElement(ProviderSignInDialog, {
      harness: "claude", accountId: "account-work", onClose: vi.fn(), onSignedIn: signedIn,
    })));
    act(() => button("Sign in to Claude Code").click());
    expect(auth.loginHarness).toHaveBeenCalledWith("claude", "account-work");
    expect(signedIn).not.toHaveBeenCalled();
    await act(async () => login.resolve());
    expect(signedIn).toHaveBeenCalledOnce();
  });

  it("offers to open the browser again only while it waits", async () => {
    const login = Promise.withResolvers<void>();
    auth.loginHarness.mockReturnValue(login.promise);
    act(() => root.render(createElement(ProviderSignInDialog, {
      harness: "claude", accountId: "account-work", onClose: vi.fn(),
    })));
    expect(document.body.textContent).not.toContain("Try again");
    act(() => button("Sign in to Claude Code").click());
    act(() => button("Browser didn’t open? Try again").click());
    expect(auth.reopenHarnessLogin).toHaveBeenCalledWith("claude", "account-work");
    act(() => button("Opening the browser…").click());
    expect(auth.reopenHarnessLogin).toHaveBeenCalledOnce();
    await act(async () => login.resolve());
    expect(document.body.textContent).not.toContain("Try again");
  });
});

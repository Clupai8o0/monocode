// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RemoteAccountPicker } from "./RemoteAccountPicker";
import type { HostAccount } from "../model/protocol";

const accounts: HostAccount[] = [
  { id: "work", provider: "codex", label: "Work" },
  { id: "side", provider: "codex", label: "Side project" },
];
let container: HTMLDivElement;
let root: Root;
let onSelect: ReturnType<typeof vi.fn>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  onSelect = vi.fn();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

async function render(accountId?: string) {
  await act(async () =>
    root.render(
      createElement(RemoteAccountPicker, { accounts, accountId, onSelect }),
    ),
  );
}
const trigger = () =>
  container.querySelector<HTMLButtonElement>('button[aria-label^="Account:"]')!;
const menu = () => document.body.querySelector<HTMLElement>('[role="menu"]');
const items = () => [
  ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
];
async function key(name: string) {
  await act(async () => {
    menu()!.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }),
    );
  });
}

it("lists the default login first and marks the chosen account", async () => {
  await render("side");
  expect(trigger().textContent).toBe("Account: Side project");
  await act(async () => trigger().click());
  expect(trigger().getAttribute("aria-expanded")).toBe("true");
  expect(items().map((item) => item.textContent)).toEqual([
    "Default login",
    "Work",
    "Side project",
  ]);
  expect(items().map((item) => item.getAttribute("aria-checked"))).toEqual([
    "false",
    "false",
    "true",
  ]);
});

it("picks an account with ArrowDown and Enter", async () => {
  await render();
  expect(trigger().textContent).toBe("Account: Default login");
  await act(async () => trigger().click());
  expect(menu()!.getAttribute("aria-activedescendant")).toBe(items()[0].id);
  await key("ArrowDown");
  expect(menu()!.getAttribute("aria-activedescendant")).toBe(items()[1].id);
  await key("Enter");
  expect(onSelect).toHaveBeenCalledWith("work");
  expect(menu()).toBeNull();
  expect(document.activeElement).toBe(trigger());
});

it("wraps with ArrowUp and picks the default login as undefined", async () => {
  await render("work");
  await act(async () => trigger().click());
  // Opens on the chosen account.
  expect(menu()!.getAttribute("aria-activedescendant")).toBe(items()[1].id);
  await key("ArrowUp");
  await key("Enter");
  expect(onSelect).toHaveBeenCalledWith(undefined);
});

it("closes on Escape without picking", async () => {
  await render();
  await act(async () => trigger().click());
  expect(menu()).not.toBeNull();
  await key("Escape");
  expect(menu()).toBeNull();
  expect(onSelect).not.toHaveBeenCalled();
  expect(trigger().getAttribute("aria-expanded")).toBe("false");
  expect(document.activeElement).toBe(trigger());
});

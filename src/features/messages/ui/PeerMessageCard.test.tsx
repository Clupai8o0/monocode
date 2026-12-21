// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { PeerMessageCard } from "./PeerMessageCard";

let container: HTMLDivElement;
let root: Root;
const card = { name: "West", body: "First\n  <quoted> & second", at: new Date(2026, 1, 3, 4, 5).getTime() };

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

it("shows the sender, local time and literal message, opening a linked sender", () => {
  act(() => root.render(<PeerMessageCard card={{ ...card, fromSessionId: "w" }} />));
  const element = container.querySelector('[data-peer-message-card][data-from-session-id="w"]')!;
  expect(element.textContent).toContain("Message from");
  expect(element.querySelector("time")?.textContent).toBe("04:05");
  expect(element.querySelector("p")?.textContent).toBe(card.body);
  const sender = element.querySelector("button")!;
  expect(sender.textContent).toBe("West");
  const open = vi.fn();
  window.addEventListener("monocode:open-session", open, { once: true });
  act(() => sender.click());
  expect(open.mock.calls[0][0].detail).toEqual({ sessionId: "w" });
});

it("renders an outside sender as text", () => {
  act(() => root.render(<PeerMessageCard card={card} />));
  expect(container.textContent).toContain("West");
  expect(container.querySelector("button")).toBeNull();
});

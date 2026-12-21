// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createMono, saveMonoJob } from "../../features/monos/model/mono";
import { saveSidebarDensity } from "../../features/settings/model/appearance";
import { loadMonosEnabled } from "../../features/settings/model/settings";
import { MonoRailSection } from "./MonoRailSection";

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

function render(props: Partial<Parameters<typeof MonoRailSection>[0]> = {}) {
  const onCreate = vi.fn();
  act(() =>
    root.render(
      createElement(MonoRailSection, {
        states: new Map(),
        onOpen: () => {},
        onCreate,
        onDelete: () => {},
        ...props,
      }),
    ),
  );
  return onCreate;
}

const intro = () => document.body.querySelector('[aria-label="Meet Monos"]');
const button = (label: string) =>
  [...document.body.querySelectorAll("button")].find(
    (entry) => entry.textContent === label,
  )!;

it("shows the intro card in place of the list while there is no mono", () => {
  const onCreate = render();
  expect(intro()).not.toBeNull();
  expect(container.querySelector('[aria-label="New mono"]')).toBeNull();

  act(() => button("Create mono").click());
  expect(onCreate).toHaveBeenCalledOnce();
});

it("turns monos off from the intro's switch", () => {
  render();
  act(() => container.querySelector<HTMLElement>('[role="switch"]')!.click());
  expect(loadMonosEnabled()).toBe(false);
});

it("lists monos once there are some, with the plus in the header", () => {
  createMono();
  render();
  expect(intro()).toBeNull();
  expect(container.querySelectorAll('[aria-label="New mono"]')).toHaveLength(1);
});

it("counts a mono's unread replies, except the one open", () => {
  const mono = createMono();
  const badge = () => container.querySelector("[data-mono-unread]");
  render({ unseenCounts: new Map([[mono.id, 3]]) });
  expect(badge()?.textContent).toBe("3");
  expect(
    container.querySelector(`[aria-label*="3 new replies"]`),
  ).not.toBeNull();

  render({ unseenCounts: new Map([[mono.id, 120]]) });
  expect(badge()?.textContent).toBe("99+");

  render({ activeId: mono.id, unseenCounts: new Map([[mono.id, 3]]) });
  expect(badge()).toBeNull();
});

it("keeps compact Monos on one line with job details in the label", () => {
  const mono = createMono(["/workspace/demo"]);
  saveMonoJob(mono.id, "Fixes merges");
  render();
  const row = container.querySelector<HTMLElement>("[data-mono-status]")!;
  const button = row.querySelector("button")!;
  expect(row.classList).toContain("h-7");
  expect(button.firstElementChild?.classList).toContain("size-4");
  expect(row.querySelector("[data-mono-line]")).toBeNull();
  expect(button.textContent).not.toContain("Fixes merges");
  expect(button.title).toContain("Fixes merges");
  expect(button.getAttribute("aria-label")).toContain("demo");

  render({
    states: new Map([
      [mono.id, { status: "working", activity: "Reading the diff" }],
    ]),
  });
  expect(row.querySelector("[data-mono-line]")).toBeNull();
  expect(row.querySelector(".shimmer-text")).not.toBeNull();
  expect(button.textContent).toContain("Reading the diff");
  expect(button.getAttribute("aria-label")).toContain("Fixes merges");

  const states = new Map([
    [mono.id, { status: "needs-you" as const, activity: "" }],
  ]);
  render({ states });
  // Only a working Mono shimmers; one waiting on you just says so.
  expect(row.querySelector(".shimmer-text")).toBeNull();
  expect(button.textContent).toContain("Needs you");

  render({ project: "/workspace/demo", states });
  expect(button.firstElementChild?.classList).toContain("size-5");
  render({ project: "/workspace/demo" });
  expect(row.classList).toContain("h-11");
  expect(row.querySelector("[data-mono-line]")?.textContent).toBe(
    "Fixes merges",
  );
});

it("shows the job or current activity under the name in Comfortable", () => {
  saveSidebarDensity("comfortable");
  const mono = createMono();
  const line = () => container.querySelector("[data-mono-line]")?.textContent;
  render();
  expect(line()).toBeUndefined();

  act(() => saveMonoJob(mono.id, "  Fixes   merges "));
  render();
  expect(line()).toBe("Fixes merges");
  expect(container.querySelector('[aria-label*="Fixes merges"]')).not.toBeNull();

  render({
    states: new Map([
      [mono.id, { status: "working", activity: "Reading the diff" }],
    ]),
  });
  expect(line()).toBe("Reading the diff");
});

it("folds to the monos with something to show, and remembers it", () => {
  const idle = createMono();
  const busy = createMono();
  const unread = createMono();
  const props = {
    states: new Map([[busy.id, { status: "working" as const }]]),
    unseenCounts: new Map([[unread.id, 1]]),
  };
  const rows = () => container.querySelectorAll("[data-mono-status]").length;
  render(props);
  expect(rows()).toBe(3);

  const fold = () =>
    container.querySelector<HTMLElement>("button[aria-expanded]")!;
  act(() => fold().click());
  expect(rows()).toBe(2);
  expect(fold().textContent).toBe("Monos3");

  act(() => root.unmount());
  root = createRoot(container);
  render({ ...props, activeId: idle.id });
  expect(fold().getAttribute("aria-expanded")).toBe("false");
  expect(rows()).toBe(3);

  act(() => fold().click());
  expect(fold().getAttribute("aria-expanded")).toBe("true");
});

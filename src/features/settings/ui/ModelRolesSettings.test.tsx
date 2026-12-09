// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OperatorPolicy } from "../../agent-app/model/operatorPolicy";
import { saveOperatorPolicy } from "../../agent-app/data/operatorPolicyStore";
import { ModelRolesSettings } from "./ModelRolesSettings";

const store = vi.hoisted(() => ({
  policy: null as OperatorPolicy | null,
  fail: null as Error | null,
  listeners: new Set<() => void>(),
}));

vi.mock("../../agent-app/data/operatorPolicyStore", () => ({
  loadOperatorPolicy: vi.fn(async () => store.policy),
  saveOperatorPolicy: vi.fn(async (next: OperatorPolicy) => {
    if (store.fail) {
      throw store.fail;
    }
    store.policy = next;
    for (const listener of store.listeners) {
      listener();
    }
  }),
  subscribeOperatorPolicy: (listener: () => void) => {
    store.listeners.add(listener);
    return () => {
      store.listeners.delete(listener);
    };
  },
}));

vi.mock("../../../integrations/harness/core/availability", () => ({
  isHarnessAvailable: (id: string) => id === "claude" || id === "codex",
  hasProbedHarnessAvailability: () => true,
  getHarnessAvailabilitySnapshot: () => 0,
  subscribeHarnessAvailability: () => () => {},
  probeHarnessAvailability: async () => {},
  harnessUnavailableHint: () => "",
}));

vi.mock("../../sessions/model/models", () => ({
  modelsFor: (harness: string) => {
    if (harness === "claude") {
      return [
        { id: "claude:opus-5-5", harness: "claude", name: "Claude Opus 5.5" },
        { id: "claude:sonnet-5", harness: "claude", name: "Claude Sonnet 5" },
      ];
    }
    if (harness === "codex") {
      return [{ id: "codex:gpt-5.4", harness: "codex", name: "GPT-5.4" }];
    }
    return [];
  },
}));

let container: HTMLDivElement;
let root: Root;

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

async function render(cwd?: string | null) {
  await act(async () => root.render(createElement(ModelRolesSettings, { cwd })));
  await flush();
}

function lastSaved(): OperatorPolicy {
  const calls = vi.mocked(saveOperatorPolicy).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1]![0];
}

function setInputValue(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLInputElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function setSelectValue(select: HTMLSelectElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(
    HTMLSelectElement.prototype,
    "value",
  )!.set!;
  act(() => {
    setter.call(select, value);
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store.policy = {
    version: 1,
    clientFolders: [],
    projects: {},
    models: {
      lead: [
        { harness: "claude", model: "claude:opus-5-5", weight: 60 },
        { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
      ],
    },
  };
  store.fail = null;
  store.listeners.clear();
  vi.mocked(saveOperatorPolicy).mockClear();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("ModelRolesSettings", () => {
  it("saves the new table when a weight changes and updates rank badges", async () => {
    await render();

    const weightInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Weight for GPT-5.4 as Lead"]',
    )!;
    expect(weightInput).not.toBeNull();
    expect(weightInput.value).toBe("55");

    setInputValue(weightInput, "80");
    await flush();

    expect(lastSaved().models?.lead).toEqual([
      { harness: "claude", model: "claude:opus-5-5", weight: 60 },
      { harness: "codex", model: "codex:gpt-5.4", weight: 80 },
    ]);

    const leadList = container.querySelector('[aria-label="Lead models"]')!;
    const rows = [...leadList.querySelectorAll("li")];
    expect(rows[0]!.textContent).toContain("Claude Opus 5.5");
    expect(rows[0]!.textContent).toContain("2nd");
    expect(rows[1]!.textContent).toContain("GPT-5.4");
    expect(rows[1]!.textContent).toContain("1st");
  });

  it("reorders rows when Move up is clicked", async () => {
    await render();

    const leadList = container.querySelector('[aria-label="Lead models"]')!;
    const moveUpButtons = [
      ...leadList.querySelectorAll<HTMLButtonElement>('button[aria-label="Move up"]'),
    ];
    expect(moveUpButtons[0]!.disabled).toBe(true);
    expect(moveUpButtons[1]!.disabled).toBe(false);

    await act(async () => moveUpButtons[1]!.click());
    await flush();

    expect(lastSaved().models?.lead).toEqual([
      { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
      { harness: "claude", model: "claude:opus-5-5", weight: 60 },
    ]);
  });

  it("adds a model at weight 50 from the role select", async () => {
    await render();

    const select = container.querySelector<HTMLSelectElement>(
      'select[aria-label="Add a model to Lead"]',
    )!;
    setSelectValue(select, "claude\u0000claude:sonnet-5");
    await flush();

    expect(lastSaved().models?.lead).toEqual([
      { harness: "claude", model: "claude:opus-5-5", weight: 60 },
      { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
      { harness: "claude", model: "claude:sonnet-5", weight: 50 },
    ]);
  });

  it("writes into projects[key].models when the project switch is on and leaves policy.models untouched", async () => {
    const projectPath = "/Users/me/projects/monocode";
    const originalGlobal = structuredClone(store.policy!.models);
    await render(projectPath);

    const projectSwitch = container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="This project"]',
    )!;
    expect(projectSwitch).not.toBeNull();
    expect(container.textContent).toContain("monocode");

    await act(async () => projectSwitch.click());
    await flush();

    expect(container.textContent).toContain("Uses the global list");
    const setButtons = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].filter((button) => button.textContent === "Set for this project");
    expect(setButtons.length).toBeGreaterThan(0);

    // Override the first role (Lead) for this project.
    await act(async () => setButtons[0]!.click());
    await flush();

    const savedAfterSet = lastSaved();
    expect(savedAfterSet.models).toEqual(originalGlobal);
    expect(savedAfterSet.projects[projectPath]?.models?.lead).toEqual([
      { harness: "claude", model: "claude:opus-5-5", weight: 60 },
      { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
    ]);

    // Edit weight in project mode: global stays untouched.
    const weightInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Weight for Claude Opus 5.5 as Lead"]',
    )!;
    setInputValue(weightInput, "90");
    await flush();

    const savedAfterEdit = lastSaved();
    expect(savedAfterEdit.models).toEqual(originalGlobal);
    expect(savedAfterEdit.projects[projectPath]?.models?.lead).toEqual([
      { harness: "claude", model: "claude:opus-5-5", weight: 90 },
      { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
    ]);

    // Clearing the last project role sets models: undefined (removes project rule).
    const useGlobal = [
      ...container.querySelectorAll<HTMLButtonElement>("button"),
    ].find((button) => button.textContent === "Use global")!;
    await act(async () => useGlobal.click());
    await flush();

    const savedAfterClear = lastSaved();
    expect(savedAfterClear.models).toEqual(originalGlobal);
    expect(savedAfterClear.projects[projectPath]).toBeUndefined();
  });

  it("shows Default for unstored roles and copies defaults in on first edit", async () => {
    store.policy = { version: 1, clientFolders: [], projects: {} };
    await render();

    expect(container.textContent).toContain("Default");
    const weightInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Weight for Claude Opus 5.5 as Lead"]',
    )!;
    setInputValue(weightInput, "75");
    await flush();

    expect(lastSaved().models?.lead).toEqual([
      { harness: "claude", model: "claude:opus-5-5", weight: 75 },
      { harness: "codex", model: "codex:gpt-5.4", weight: 55 },
    ]);
  });

  it("shows an error alert when saving fails", async () => {
    store.fail = new Error("disk full");
    await render();

    const weightInput = container.querySelector<HTMLInputElement>(
      'input[aria-label="Weight for GPT-5.4 as Lead"]',
    )!;
    setInputValue(weightInput, "70");
    await flush();

    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      "Could not save: disk full",
    );
  });
});

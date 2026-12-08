// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { OperatorPolicy } from "../../agent-app/model/operatorPolicy";
import { saveOperatorPolicy } from "../../agent-app/data/operatorPolicyStore";
import { pickFolders } from "../../../platform/tauri/fs";
import { searchSettings, SETTINGS_SECTIONS } from "../model/settings";
import { OperatorSettings, operatorRuleLabels } from "./OperatorSettings";

const store = vi.hoisted(() => ({
  policy: null as OperatorPolicy | null,
  listeners: new Set<() => void>(),
}));

vi.mock("../../agent-app/data/operatorPolicyStore", () => ({
  loadOperatorPolicy: vi.fn(async () => store.policy),
  saveOperatorPolicy: vi.fn(async (next: OperatorPolicy) => {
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
vi.mock("../../../platform/tauri/fs", () => ({
  pickFolders: vi.fn(async () => []),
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

async function render() {
  await act(async () => root.render(createElement(OperatorSettings)));
  await flush();
}

function button(label: string): HTMLButtonElement {
  const found = [...container.querySelectorAll<HTMLButtonElement>("button")].find(
    (item) =>
      item.getAttribute("aria-label") === label || item.textContent === label,
  );
  expect(found, `button ${label}`).toBeDefined();
  return found!;
}

async function click(label: string) {
  await act(async () => button(label).click());
  await flush();
}

function lastSaved(): OperatorPolicy {
  const calls = vi.mocked(saveOperatorPolicy).mock.calls;
  expect(calls.length).toBeGreaterThan(0);
  return calls[calls.length - 1]![0];
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  store.policy = {
    version: 1,
    clientFolders: ["/Users/me/clients"],
    projects: {},
  };
  store.listeners.clear();
  vi.mocked(saveOperatorPolicy).mockClear();
  vi.mocked(pickFolders).mockReset();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

describe("Operator settings page", () => {
  it("lists client folders with the home folder as ~", async () => {
    await render();
    expect(container.textContent).toContain("Client projects are walled off");
    expect(
      container.querySelector('[aria-label="Client folders"]')?.textContent,
    ).toContain("~/clients");
  });

  it("adds picked folders and ignores duplicates", async () => {
    vi.mocked(pickFolders).mockResolvedValue([
      "/Users/me/clients/",
      "/Users/me/upwork",
      "/Users/me/upwork",
    ]);
    await render();
    await click("Add folder…");
    expect(pickFolders).toHaveBeenCalledTimes(1);
    expect(lastSaved().clientFolders).toEqual([
      "/Users/me/clients",
      "/Users/me/upwork",
    ]);
    expect(container.textContent).toContain("~/upwork");
  });

  it("saves nothing when every picked folder is already listed", async () => {
    vi.mocked(pickFolders).mockResolvedValue(["/Users/me/clients"]);
    await render();
    await click("Add folder…");
    expect(saveOperatorPolicy).not.toHaveBeenCalled();
  });

  it("removes a client folder", async () => {
    await render();
    await click("Remove ~/clients");
    expect(lastSaved().clientFolders).toEqual([]);
    expect(container.textContent).toContain("No client folders.");
  });

  it("shows the empty state when no project has its own rule", async () => {
    await render();
    expect(container.textContent).toContain(
      "No project has its own rule. Use a project's menu to change one.",
    );
  });

  it("lists project rules and resets one", async () => {
    store.policy = {
      version: 1,
      clientFolders: [],
      projects: {
        "/Users/me/projects/app": {
          client: true,
          operator: false,
          verifyCommand: "npm test",
        },
      },
    };
    await render();
    const list = container.querySelector(
      '[aria-label="Projects with their own rules"]',
    )!;
    expect(list.textContent).toContain("app");
    expect(list.textContent).toContain("~/projects/app");
    expect(list.textContent).toContain("Client");
    expect(list.textContent).toContain("Operator off");
    expect(list.textContent).toContain("Verify: npm test");

    await click("Reset app");
    expect(
      operatorRuleLabels(lastSaved().projects["/Users/me/projects/app"] ?? {}),
    ).toEqual([]);
    expect(container.textContent).toContain("No project has its own rule.");
  });
});

describe("operatorRuleLabels", () => {
  it("names what a rule sets", () => {
    expect(operatorRuleLabels({ client: false })).toEqual(["Not client"]);
    expect(operatorRuleLabels({ operator: true })).toEqual([]);
    expect(operatorRuleLabels({})).toEqual([]);
  });
});

describe("Operator section", () => {
  it("is an Agents page", () => {
    const section = SETTINGS_SECTIONS.find((item) => item.id === "operator");
    expect(section).toMatchObject({ group: "agents", label: "Operator" });
  });

  it("is found by searching for client", () => {
    expect(searchSettings("client").map((result) => result.section)).toContain(
      "operator",
    );
  });
});

// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { OperatorPolicy } from "../../agent-app/model/operatorPolicy";
import { McpAccessSection } from "./McpAccessSection";

const invoke = vi.fn();
vi.mock("@tauri-apps/api/core", () => ({
  invoke: (...args: unknown[]) => invoke(...args),
}));

const policyState = vi.hoisted(() => ({
  policy: {
    version: 1 as const,
    clientFolders: ["/Users/me/clients"],
    projects: {},
  } as OperatorPolicy,
}));

vi.mock("../../agent-app/data/operatorPolicyStore", () => ({
  loadOperatorPolicy: vi.fn(async () => policyState.policy),
}));

let container: HTMLDivElement;
let root: Root;

type MockState = {
  enabled: boolean;
  clients: {
    id: string;
    name: string;
    level: "read" | "supervised" | "full";
    learn: "off" | "read" | "edit";
    projects: string[];
    createdAt: number;
  }[];
  command: string;
  endpointFile: string;
};

let state: MockState;
let logEntries: {
  at: number;
  client: string;
  action: string;
  target: string | null;
  ok: boolean;
  error: string | null;
}[];

async function flush() {
  for (let i = 0; i < 3; i += 1) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
  }
}

function button(label: string): HTMLButtonElement {
  const found = [
    ...container.querySelectorAll<HTMLButtonElement>("button"),
  ].find(
    (entry) =>
      entry.textContent?.trim() === label ||
      entry.getAttribute("aria-label") === label,
  );
  expect(found, `button "${label}"`).toBeDefined();
  return found!;
}

beforeEach(() => {
  const storage = new Map<string, string>();
  storage.set(
    "monocode.recentProjects",
    JSON.stringify([
      { path: "/Users/me/repo", openedAt: 2 },
      { path: "/Users/me/clients/acme", openedAt: 1 },
    ]),
  );
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => storage.set(key, value),
    removeItem: (key: string) => storage.delete(key),
  });
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

  state = {
    enabled: false,
    clients: [
      {
        id: "c1",
        name: "Codex",
        level: "read",
        learn: "off",
        projects: ["/Users/me/repo"],
        createdAt: 1000,
      },
    ],
    command: "/Applications/MonoCode.app/Contents/MacOS/monocode",
    endpointFile: "/Users/me/Library/Application Support/monocode/mcp.endpoint",
  };
  logEntries = [
    {
      at: Date.now() - 60_000,
      client: "codex",
      action: "sessions.list",
      target: "/Users/me/repo",
      ok: true,
      error: null,
    },
  ];

  invoke.mockReset();
  invoke.mockImplementation(async (command: string, args?: unknown) => {
    const payload = (args ?? {}) as Record<string, unknown>;
    switch (command) {
      case "mcp_access_state":
        return { ...state, clients: [...state.clients] };
      case "mcp_access_set_enabled":
        state = { ...state, enabled: Boolean(payload.enabled) };
        return undefined;
      case "mcp_client_create": {
        const client = {
          id: "c2",
          name: String(payload.name),
          level: payload.level as "read" | "supervised" | "full",
          learn: payload.learn as "off" | "read" | "edit",
          projects: payload.projects as string[],
          createdAt: 2000,
        };
        state = { ...state, clients: [...state.clients, client] };
        return {
          client,
          token: "secret-one-time-token-xyz",
          command: state.command,
          endpointFile: state.endpointFile,
        };
      }
      case "mcp_client_revoke":
        state = {
          ...state,
          clients: state.clients.filter((c) => c.id !== payload.id),
        };
        return undefined;
      case "mcp_access_log":
        return [...logEntries];
      case "operator_path_canonical":
        return String(payload.path);
      default:
        return undefined;
    }
  });

  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("loads state and recent calls without polling and toggles the switch", async () => {
  const intervalSpy = vi.spyOn(window, "setInterval");
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();

  expect(intervalSpy).not.toHaveBeenCalled();
  expect(container.textContent).toContain("Outside agents");
  expect(container.textContent).toContain("codex listed sessions in repo");

  const toggle = container.querySelector<HTMLButtonElement>(
    "[data-mcp-access-switch]",
  )!;
  expect(toggle).not.toBeNull();
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await act(async () => toggle.click());
  await flush();

  expect(invoke).toHaveBeenCalledWith("mcp_access_set_enabled", {
    enabled: true,
  });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
});

it("creates a client, shows config once with token, and forgets the token on close", async () => {
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();

  await act(async () => button("Add client").click());

  const input = container.querySelector<HTMLInputElement>("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, "Claude CLI");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

  const supervised = [
    ...container.querySelectorAll<HTMLButtonElement>('[role="radio"]'),
  ].find((entry) => entry.textContent?.includes("Supervised"))!;
  await act(async () => supervised.click());

  await act(async () => button("repo").click());

  const form = container.querySelector("form")!;
  await act(async () => {
    form.dispatchEvent(new Event("submit", { bubbles: true, cancelable: true }));
  });
  await flush();

  expect(invoke).toHaveBeenCalledWith("mcp_client_create", {
    name: "Claude CLI",
    level: "supervised",
    learn: "off",
    projects: ["/Users/me/repo"],
  });

  expect(container.textContent).toContain("The token is shown only this once");
  expect(container.textContent).toContain("secret-one-time-token-xyz");
  expect(container.textContent).toContain("[mcp_servers.monocode]");
  expect(container.textContent).toContain('"mcpServers"');

  await act(async () => button("Close").click());
  expect(container.textContent).not.toContain("secret-one-time-token-xyz");
  expect(container.querySelector("[data-mcp-created]")).toBeNull();
});

it.each([
  ["Read", "read"],
  ["Edit roadmaps", "edit"],
])("allows Learning alone and shows %s on the client row", async (label, learn) => {
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();
  expect(container.querySelector("li")?.textContent).not.toContain("Learning");
  await act(async () => button("Add client").click());
  expect(button("Off").getAttribute("aria-checked")).toBe("true");
  const input = container.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, "Study");
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(button("Create client").disabled).toBe(true);
  await act(async () => button(label).click());
  expect(button("Create client").disabled).toBe(false);
  await act(async () => button("Create client").click());
  await flush();
  expect(invoke).toHaveBeenCalledWith("mcp_client_create", {
    name: "Study", level: "read", learn, projects: [],
  });
  const row = container.querySelector("ul li:last-child")!;
  expect(row.textContent).toContain("Learning");
  expect(row.textContent).toContain(label);
  await act(async () => button("Add client").click());
  expect(button("Off").getAttribute("aria-checked")).toBe("true");
});

it("warns that a single client project blocks Learning", async () => {
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();
  await act(async () => button("Add client").click());
  await act(async () => button("Read").click());
  await act(async () => button("acme").click());
  await flush();
  expect(container.querySelector("[role=alert]")?.textContent).toMatch(/client project.*Learning/);
});

it("confirms before revoking a client", async () => {
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();

  expect(container.textContent).toContain("Codex");
  await act(async () => button("Revoke").click());
  expect(invoke).not.toHaveBeenCalledWith("mcp_client_revoke", { id: "c1" });

  await act(async () => button("Confirm revoke").click());
  await flush();

  expect(invoke).toHaveBeenCalledWith("mcp_client_revoke", { id: "c1" });
  expect(container.textContent).not.toContain("Revoke");
});

it("warns when chosen projects mix a client project with another project", async () => {
  await act(async () => root.render(createElement(McpAccessSection)));
  await flush();

  await act(async () => button("Add client").click());
  await act(async () => button("repo").click());
  await flush();
  expect(container.querySelector("[data-mcp-client-mix-warning]")).toBeNull();

  await act(async () => button("acme").click());
  await flush();
  const warning = container.querySelector("[data-mcp-client-mix-warning]");
  expect(warning).not.toBeNull();
  expect(warning?.textContent).toContain("acme");
  expect(warning?.textContent).toContain("refused");
});

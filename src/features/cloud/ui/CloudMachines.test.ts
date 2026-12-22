// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ConnectionsSettings } from "../../connections/ui/ConnectionsSettings";
import { refreshRemoteMachines } from "../../connections/model/connections";
import type { SshSetup } from "../../connections/model/protocol";
import { CloudMachines } from "./CloudMachines";
import type { CloudOffer, CloudStatus } from "../model/cloudApi";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock(
  "../../connections/model/connections",
  async (importOriginal) => {
    const actual =
      await importOriginal<
        typeof import("../../connections/model/connections")
      >();
    return { ...actual, refreshRemoteMachines: vi.fn() };
  },
);

const emptyStatus: CloudStatus = {
  hasHetznerToken: false,
  hasClaudeToken: false,
  servers: [],
  unknown: [],
};

const offers: CloudOffer[] = [
  {
    name: "cpx22",
    cores: 2,
    memoryGb: 4,
    diskGb: 80,
    architecture: "x86",
    priceHourly: 0.012,
    priceMonthly: 8,
    currency: "EUR",
  },
  {
    name: "cpx32",
    cores: 4,
    memoryGb: 8,
    diskGb: 160,
    architecture: "x86",
    priceHourly: 0.024,
    priceMonthly: 16,
    currency: "EUR",
  },
];

let container: HTMLDivElement;
let root: Root;
let cloudStatus: CloudStatus;
let job: SshSetup;
let forgetUnchecked = false;
let forgetExists = false;

function installInvoke() {
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_machines") return [];
    if (command === "cloud_status") return { ...cloudStatus };
    if (command === "cloud_offers") return [...offers];
    if (command === "cloud_save_tokens") {
      const args = params as {
        hetznerToken?: string | null;
        claudeToken?: string | null;
      };
      if (args.hetznerToken)
        cloudStatus = { ...cloudStatus, hasHetznerToken: true };
      if (args.claudeToken)
        cloudStatus = { ...cloudStatus, hasClaudeToken: true };
      return;
    }
    if (command === "cloud_create") return "cloud-job";
    if (command === "cloud_delete") {
      const { serverId } = params as { serverId: number };
      cloudStatus = {
        ...cloudStatus,
        servers: cloudStatus.servers.filter((s) => s.serverId !== serverId),
        unknown: cloudStatus.unknown.filter((s) => s.serverId !== serverId),
      };
      return;
    }
    if (command === "cloud_forget") {
      const { serverId, force } = params as {
        serverId: number;
        force?: boolean;
      };
      if (forgetExists)
        throw "This server still exists on Hetzner and is billing. Use Delete server.";
      if (forgetUnchecked && !force)
        throw "Couldn't confirm with Hetzner that the server is gone, so it stays listed. Hetzner API error (HTTP 401, unauthorized): bad token";
      cloudStatus = {
        ...cloudStatus,
        servers: cloudStatus.servers.filter((s) => s.serverId !== serverId),
      };
      return;
    }
    if (command === "remote_ssh_poll") return { ...job };
    if (command === "remote_ssh_cancel") return;
    if (command === "remote_ssh_hosts") return ["vivobook", "lenovo", "pi"];
    throw new Error(`Unexpected command ${command}`);
  });
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  cloudStatus = { ...emptyStatus };
  forgetUnchecked = false;
  forgetExists = false;
  job = { id: "cloud-job", message: "Creating server…", done: false };
  vi.mocked(refreshRemoteMachines).mockClear();
  vi.mocked(invoke).mockReset();
  installInvoke();
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const button = (name: string | RegExp) =>
  [...container.querySelectorAll("button")].find((entry) =>
    typeof name === "string"
      ? entry.textContent?.trim() === name
      : name.test(entry.textContent ?? ""),
  )!;

async function renderCloud() {
  await act(async () => root.render(createElement(CloudMachines)));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
}

it("asks for prices only once a Hetzner token is saved", async () => {
  await renderCloud();
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([command]) => command === "cloud_offers"),
  ).toBe(false);
  expect(container.querySelector("details")?.open).toBe(true);
});

it("saves only the entered token, clears the field and loads Singapore prices", async () => {
  await renderCloud();
  const token = container.querySelector<HTMLInputElement>(
    'input[aria-label="Hetzner API token"]',
  )!;
  expect(token.type).toBe("password");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!
      .call(token, "  FakeHetznerToken  ");
    token.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button("Save tokens").click());
  expect(invoke).toHaveBeenCalledWith("cloud_save_tokens", {
    hetznerToken: "FakeHetznerToken",
    claudeToken: null,
  });
  expect(token.value).toBe("");
  expect(container.innerHTML).not.toContain("FakeHetznerToken");
  expect(invoke).toHaveBeenCalledWith("cloud_offers", { location: "sin" });
  expect(container.textContent).toContain("cpx22");
  expect(button(/^Create and connect/).disabled).toBe(true);
});

it("renders offers with prices and selects a server type", async () => {
  cloudStatus = { ...emptyStatus, hasHetznerToken: true, hasClaudeToken: true };
  await renderCloud();
  expect(container.textContent).toContain("€0.012/h · about €8/mo");
  expect(container.textContent).toContain("cpx32");
  const cpx32 = container.querySelector<HTMLInputElement>(
    'input[type="radio"][value="cpx32"]',
  )!;
  await act(async () => {
    cpx32.click();
  });
  expect(cpx32.checked).toBe(true);
});

it("drops the old location's prices when the location changes", async () => {
  cloudStatus = { ...emptyStatus, hasHetznerToken: true, hasClaudeToken: true };
  await renderCloud();
  expect(button(/^Create and connect/).textContent).toContain("€0.012/h");
  const usual = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "cloud_offers") throw new Error("Hetzner API error");
    return usual(command, params);
  });
  const select = container.querySelector<HTMLSelectElement>("select")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLSelectElement.prototype,
      "value",
    )!.set!.call(select, "nbg1");
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  const create = button(/^Create and connect/);
  expect(create.textContent).toBe("Create and connect");
  expect(create.disabled).toBe(true);
  expect(container.textContent).not.toContain("€0.012/h");
});

it("calls cloud_create with selected args and polls until done", async () => {
  cloudStatus = { ...emptyStatus, hasHetznerToken: true, hasClaudeToken: true };
  await renderCloud();
  await act(async () => {
    const repo = container.querySelector<HTMLInputElement>(
      'input[placeholder="https://github.com/org/repo"]',
    )!;
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(repo, "https://github.com/org/demo");
    repo.dispatchEvent(new Event("input", { bubbles: true }));
  });
  await act(async () => button(/^Create and connect/).click());
  expect(invoke).toHaveBeenCalledWith("cloud_create", {
    serverType: "cpx22",
    location: "sin",
    repo: "https://github.com/org/demo",
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(container.textContent).toContain("Creating server…");
  job = {
    id: "cloud-job",
    message: "Ready",
    done: true,
    machine: {
      id: "m1",
      name: "Hetzner cpx22 · sin",
      environmentId: "env",
      endpoint: "ssh://monocode@1.2.3.4",
      ssh: {
        target: "monocode@1.2.3.4",
        remotePort: 3774,
        identity: { keyFile: "/x/key", knownHostsFile: "/x/known" },
      },
    },
  };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(container.textContent).toContain("is ready");
  expect(refreshRemoteMachines).toHaveBeenCalled();
});

it("cancels an in-progress create through the SSH job", async () => {
  cloudStatus = { ...emptyStatus, hasHetznerToken: true, hasClaudeToken: true };
  await renderCloud();
  await act(async () => button(/^Create and connect/).click());
  await act(async () => button("Cancel").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "cloud-job" });
  job = { ...job, done: true, error: "Cancelled" };
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Cancelled");
  expect(button(/^Create and connect/).disabled).toBe(false);
});

it("refreshes unknown servers and only deletes one after inline confirmation", async () => {
  cloudStatus = { ...emptyStatus, hasHetznerToken: true };
  await renderCloud();
  cloudStatus.unknown = [
    { serverId: 77, name: "monocode-remote", ip: "203.0.113.7", serverType: "cpx22", location: "sin" },
  ];
  await act(async () => {
    await vi.advanceTimersByTimeAsync(30_000);
  });
  expect(container.textContent).toContain("Also on your Hetzner account");
  const remove = container.querySelector<HTMLButtonElement>(
    '[aria-label="Delete monocode-remote"]',
  )!;
  await act(async () => remove.click());
  expect(button("Remove from list only")).toBeUndefined();
  expect(button("Remove anyway")).toBeUndefined();
  await act(async () => button("Cancel").click());
  expect(button("Delete server")).toBeUndefined();
  await act(async () => remove.click());
  expect(invoke).not.toHaveBeenCalledWith("cloud_delete", expect.anything());
  await act(async () => button("Delete server").click());
  expect(invoke).toHaveBeenCalledWith("cloud_delete", { serverId: 77 });
  expect(container.textContent).not.toContain("monocode-remote");
  expect(container.textContent).not.toContain("Also on your Hetzner account");
  expect(refreshRemoteMachines).toHaveBeenCalled();
});

it("confirms delete before cloud_delete", async () => {
  cloudStatus = {
    ...emptyStatus,
    hasHetznerToken: true,
    servers: [
      {
        serverId: 42,
        name: "monocode-ab12cd",
        ip: "203.0.113.7",
        serverType: "cpx22",
        location: "sin",
        createdAt: Math.floor(Date.now() / 1000) - 7200,
        priceHourly: 0.012,
        currency: "EUR",
      },
    ],
  };
  await renderCloud();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Delete monocode-ab12cd"]',
      )!
      .click(),
  );
  expect(invoke).not.toHaveBeenCalledWith("cloud_delete", expect.anything());
  await act(async () => button("Delete server").click());
  expect(invoke).toHaveBeenCalledWith("cloud_delete", { serverId: 42 });
});

it("can remove a server deleted in the console from the list only", async () => {
  cloudStatus = {
    ...emptyStatus,
    hasHetznerToken: true,
    servers: [
      {
        serverId: 42,
        name: "monocode-ab12cd",
        ip: "203.0.113.7",
        serverType: "cpx22",
        location: "sin",
        createdAt: Math.floor(Date.now() / 1000) - 7200,
        priceHourly: 0.012,
        currency: "EUR",
      },
    ],
  };
  await renderCloud();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Delete monocode-ab12cd"]',
      )!
      .click(),
  );
  await act(async () => button("Remove from list only").click());
  expect(invoke).toHaveBeenCalledWith("cloud_forget", { serverId: 42 });
  expect(invoke).not.toHaveBeenCalledWith("cloud_delete", expect.anything());
  expect(container.textContent).toContain("Removed from the list.");
  expect(container.textContent).not.toContain("monocode-ab12cd");
});

it("offers Remove anyway only when Hetzner can't check the server", async () => {
  forgetUnchecked = true;
  cloudStatus = {
    ...emptyStatus,
    hasHetznerToken: true,
    servers: [
      {
        serverId: 42,
        name: "monocode-ab12cd",
        ip: "203.0.113.7",
        serverType: "cpx22",
        location: "sin",
        createdAt: Math.floor(Date.now() / 1000) - 7200,
        priceHourly: 0.012,
        currency: "EUR",
      },
    ],
  };
  await renderCloud();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>(
        '[aria-label="Delete monocode-ab12cd"]',
      )!
      .click(),
  );
  expect(container.textContent).not.toContain("Remove anyway");
  await act(async () => button("Remove from list only").click());
  expect(container.textContent).toContain("Couldn't confirm with Hetzner");
  expect(container.textContent).toContain("monocode-ab12cd");
  // Hetzner answers on retry that it still exists: the offer goes away.
  forgetExists = true;
  await act(async () => button("Remove from list only").click());
  expect(container.textContent).toContain("still exists on Hetzner");
  expect(container.textContent).not.toContain("Remove anyway");
  forgetExists = false;
  await act(async () => button("Remove from list only").click());
  await act(async () => button("Remove anyway").click());
  expect(invoke).toHaveBeenCalledWith("cloud_forget", {
    serverId: 42,
    force: true,
  });
  expect(container.textContent).toContain("Removed from the list.");
  expect(container.textContent).not.toContain("monocode-ab12cd");
});

it("never shows saved tokens in the inputs", async () => {
  cloudStatus = {
    ...emptyStatus,
    hasHetznerToken: true,
    hasClaudeToken: true,
  };
  await renderCloud();
  expect(container.textContent).toContain("Saved");
  const passwords = container.querySelectorAll<HTMLInputElement>(
    'input[type="password"]',
  );
  expect([...passwords].every((input) => input.value === "")).toBe(true);
});

it("fills the SSH address from SSH config chips", async () => {
  await act(async () => root.render(createElement(ConnectionsSettings)));
  await act(async () => button("Add machine").click());
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(container.textContent).toContain("From your SSH config:");
  expect(container.textContent).toContain("vivobook");
  await act(async () => button("lenovo").click());
  expect(
    container.querySelector<HTMLInputElement>(
      'input[placeholder="user@my-mac-mini or an SSH alias"]',
    )!.value,
  ).toBe("lenovo");
});

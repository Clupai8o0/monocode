// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import { ConnectionsSettings } from "./ConnectionsSettings";
import { machineUpdatesOn, setUpkeepNote } from "../model/machineUpkeep";
import {
  REMOTE_PROVIDERS,
  type RemoteMachine,
  type SshSetup,
} from "../model/protocol";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
let container: HTMLDivElement;
let root: Root;
let state: SshSetup;
let machines: RemoteMachine[];
const lastSeenKey = "monocode.connections.lastSeen";
const bundled = { version: "0.16.0", id: "0.16.0-3f4d0ee9f873" };
const previous = { version: "0.16.0", id: "0.16.0-abcd12345678" };
const machine: RemoteMachine = {
  id: "machine",
  name: "Home Mac",
  environmentId: "env",
  endpoint: "ssh://me@home",
  ssh: { target: "me@home", remotePort: 3775, engine: "next" },
};
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  localStorage.removeItem(lastSeenKey);
  machines = [];
  state = { id: "setup", message: "Installing host…", done: false };
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command) => {
    if (command === "remote_machines") return [...machines];
    if (command === "remote_host_build") return bundled;
    if (command === "remote_ssh_begin" || command === "remote_ssh_reconnect")
      return "setup";
    if (command === "remote_ssh_poll") return { ...state };
    if (command === "remote_request")
      return { environmentId: "env", providers: ["codex"] };
    if (command === "remote_disconnect") {
      machines = [];
      return;
    }
    if (command === "remote_ssh_cancel" || command === "remote_ssh_answer")
      return;
    if (command === "cloud_status")
      return {
        hasHetznerToken: false,
        hasClaudeToken: false,
        servers: [],
        unknown: [],
      };
    if (command === "cloud_offers") return [];
    if (command === "remote_ssh_hosts") return [];
    throw new Error(`Unexpected command ${command}`);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => root.unmount());
  localStorage.removeItem(lastSeenKey);
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});
const button = (name: string) =>
  [...container.querySelectorAll("button")].find(
    (button) => button.textContent?.trim() === name,
  )!;
async function render() {
  await act(async () => root.render(createElement(ConnectionsSettings)));
}
async function fill(selector: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(selector)!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value",
    )!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}
async function start() {
  await render();
  await act(async () => button("Add machine").click());
  await fill(
    'input[placeholder="user@my-mac-mini or an SSH alias"]',
    "me@home",
  );
  await act(async () => button("Connect").click());
}
async function poll() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(400);
  });
}

function describeMachines(
  hosts: Record<
    string,
    { version: string; id?: string } | undefined | "offline"
  >,
  appId: string | null = bundled.id,
) {
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_host_build") return { ...bundled, id: appId };
    if (command === "remote_request") {
      const { machineId } = params as { machineId: string };
      const build = hosts[machineId];
      if (build === "offline") throw new Error("Offline");
      return {
        environmentId: "env",
        providers: ["codex"],
        capabilities: ["workspace.run", "git.worktreeCreate"],
        build,
      };
    }
    return fallback(command, params);
  });
}

function mockSecrets(tokenPresent = false, apiKeyResult = "ok") {
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  const refs = new Map([["API_KEY", "op://Agents/app/key"]]);
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "remote_op_grant") {
      tokenPresent = true;
      return { name: "monocode-home-mac-20261218", expiresInDays: 7 };
    }
    if (command !== "remote_request") return fallback(command, args);
    const { method, params } = args as {
      method: string;
      params: { name: string; ref: string };
    };
    switch (method) {
      case "environment.describe":
        return {
          environmentId: "env",
          providers: ["codex"],
          capabilities: ["workspace.run", "git.worktreeCreate", "secrets"],
          build: bundled,
        };
      case "secrets.list":
        return Array.from(refs, ([name, ref]) => ({ name, ref }));
      case "secrets.check":
        return {
          tokenPresent,
          results: { API_KEY: apiKeyResult, SERVICE_KEY: "not found" },
        };
      case "secrets.set":
        refs.set(params.name, params.ref);
        return { ok: true };
      case "secrets.remove":
        refs.delete(params.name);
        return { ok: true };
      default:
        throw new Error(`Unexpected method ${method}`);
    }
  });
}

async function openSecrets(tokenPresent = false) {
  machines = [machine];
  mockSecrets(tokenPresent);
  await render();
  expect(requested("secrets.list")).toBe(false);
  expect(requested("secrets.check")).toBe(false);
  await act(async () => button("Secrets").click());
}

it("labels a machine with its own SSH identity as a cloud server on the Next engine", async () => {
  machines = [
    machine,
    {
      ...machine,
      id: "cloud",
      name: "Singapore",
      ssh: {
        target: "monocode@203.0.113.7",
        remotePort: 3775,
        engine: "next",
        identity: { keyFile: "/cloud/key", knownHostsFile: "/cloud/known" },
      },
    },
  ];
  await render();
  expect(container.textContent).toContain("Cloud server");
  expect(container.textContent).not.toContain("SSH · monocode@203.0.113.7");
  expect(container.textContent).toContain("SSH · me@home");
  expect(container.textContent).not.toContain("Added by an older MonoCode");
});

it("hides Secrets without the capability or a Next SSH connection", async () => {
  machines = [machine];
  describeMachines({ machine: bundled });
  await render();
  expect(button("Secrets")).toBeUndefined();
  act(() => root.unmount());
  root = createRoot(container);
  machines = [
    { ...machine, id: "url", ssh: null },
    { ...machine, id: "old", ssh: { target: "legacy", remotePort: 3774 } },
  ];
  mockSecrets();
  await render();
  expect(button("Secrets")).toBeUndefined();
  expect(requested("secrets.check")).toBe(false);
});

it("says when the machine's 1Password token is refused", async () => {
  machines = [machine];
  mockSecrets(true, "1Password refused the token");
  await render();
  await act(async () => button("Secrets").click());
  expect(container.textContent).toContain(
    "1Password: token refused or expired · replace access",
  );
  expect(button("Replace 1Password access")).toBeTruthy();
});

const nameInput = 'input[placeholder="API_KEY"]';
const refInput = 'input[placeholder="op://Agents/item/field"]';

it("lists, adds and removes references and checks them after each change", async () => {
  await openSecrets(true);
  expect(container.textContent).toContain("1Password: connected");
  expect(container.textContent).toContain("API_KEY → op://Agents/app/key");
  expect(container.textContent).toContain("ok");
  await fill(nameInput, "SERVICE_KEY");
  await fill(refInput, "op://Agents/service/auth/key");
  await act(async () => button("Add").click());
  expect(invoke).toHaveBeenCalledWith("remote_request", {
    machineId: machine.id,
    method: "secrets.set",
    params: { name: "SERVICE_KEY", ref: "op://Agents/service/auth/key" },
  });
  expect(container.textContent).toContain(
    "SERVICE_KEY → op://Agents/service/auth/key",
  );
  expect(container.textContent).toContain("not found");
  await act(async () => button("Remove").click());
  expect(invoke).toHaveBeenCalledWith("remote_request", {
    machineId: machine.id,
    method: "secrets.remove",
    params: { name: "API_KEY" },
  });
  expect(container.textContent).not.toContain("op://Agents/app/key");
  for (const method of ["secrets.list", "secrets.check"]) {
    expect(
      vi
        .mocked(invoke)
        .mock.calls.filter(
          ([, args]) => (args as { method?: string })?.method === method,
        ),
    ).toHaveLength(3);
  }
  await act(async () => button("Secrets").click());
  expect(container.textContent).not.toContain("SERVICE_KEY");
});

it("rejects invalid names and references before contacting the host", async () => {
  await openSecrets();
  for (const [name, ref] of [
    ["bad-name", "op://Agents/app/key"],
    ["PATH", "op://Agents/app/key"],
    ["OP_TOKEN", "op://Agents/app/key"],
    ["A".repeat(65), "op://Agents/app/key"],
    ["VALID", "op://Other/app/key"],
    ["VALID", "op://Agents/missing"],
    ["VALID", "op://Agents/ app/key"],
  ]) {
    await fill(nameInput, name);
    await fill(refInput, ref);
    vi.mocked(invoke).mockClear();
    await act(async () => button("Add").click());
    expect(invoke).not.toHaveBeenCalled();
    expect(container.querySelector('[role="alert"]')).toBeTruthy();
  }
});

it("grants seven days by default and only retries a conflict after Replace", async () => {
  await openSecrets();
  expect(container.textContent).toContain("1Password: not set up");
  vi.mocked(invoke).mockRejectedValueOnce(
    "This machine already has a 1Password token. Choose Replace to swap it.",
  );
  await act(async () => button("Give 1Password access").click());
  const grants = () =>
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "remote_op_grant");
  expect(grants()).toEqual([
    ["remote_op_grant", { machineId: machine.id, days: 7, replace: false }],
  ]);
  await act(async () => button("Replace").click());
  expect(grants()[1]).toEqual([
    "remote_op_grant",
    { machineId: machine.id, days: 7, replace: true },
  ]);
  expect(container.textContent).toContain("1Password: connected");
  expect(button("Replace")).toBeUndefined();
});

it("uses the selected expiry for a deliberate replacement and respects SSH setup", async () => {
  await openSecrets(true);
  const select = container.querySelector("select")!;
  expect(Array.from(select.options, (option) => option.value)).toEqual([
    "1",
    "7",
    "30",
  ]);
  await act(async () => {
    select.value = "30";
    select.dispatchEvent(new Event("change", { bubbles: true }));
  });
  expect(container.textContent).toContain("expires after 30 days");
  await act(async () => button("Replace 1Password access").click());
  expect(invoke).toHaveBeenCalledWith("remote_op_grant", {
    machineId: machine.id,
    days: 30,
    replace: true,
  });
  await act(async () => button("Reconnect").click());
  expect(button("Replace 1Password access").disabled).toBe(true);
});

it("holds the SSH slot during a grant and releases it after a failed Touch ID prompt", async () => {
  await openSecrets();
  let deny!: (error: Error) => void;
  vi.mocked(invoke).mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        deny = reject;
      }),
  );
  await act(async () => button("Give 1Password access").click());
  expect(button("Reconnect").disabled).toBe(true);
  expect(container.textContent).toContain("Waiting for 1Password");
  await act(async () => deny(new Error("1Password: cancelled")));
  expect(button("Reconnect").disabled).toBe(false);
  expect(button("Give 1Password access").disabled).toBe(false);
  expect(button("Replace")).toBeUndefined();
  expect(container.querySelector('[role="alert"]')?.textContent).toBe(
    "1Password: cancelled",
  );
});

it("compares runtime IDs even for the same version and offers updates to unknown builds", async () => {
  machines = ["current", "behind", "unknown", "unpackaged"].map((id) => ({
    ...machine,
    id,
  }));
  describeMachines({
    current: bundled,
    behind: previous,
    unknown: undefined,
    unpackaged: { version: "0.15.0" },
  });
  await render();
  expect(container.textContent).toContain("Engine 0.16.0 · up to date");
  expect(container.textContent).toContain("Engine 0.16.0 · update available");
  expect(container.textContent).toContain("Engine 0.15.0 · update available");
  expect(container.textContent).toContain(
    "Engine version unknown · update to see it",
  );
  expect(container.textContent?.match(/Update Host/g)).toHaveLength(3);
  expect(button("Update all (3)")).toBeTruthy();
});

it("says what is being done to a machine by itself and leaves a person's own buttons usable", async () => {
  machines = [machine];
  describeMachines({ machine: previous });
  await render();
  expect(button("Update Host").disabled).toBe(false);
  expect(button("Update all (1)")).toBeTruthy();
  await act(async () => setUpkeepNote("machine", { kind: "updating" }));
  expect(container.textContent).toContain("Updating by itself…");
  // Their own setup stops the app's and goes first, so nothing is greyed out for it.
  expect(button("Update Host").disabled).toBe(false);
  expect(button("Reconnect").disabled).toBe(false);
  expect(button("Update all (1)")).toBeUndefined();
  await act(async () => setUpkeepNote("machine", { kind: "unsure" }));
  expect(container.textContent).toContain(
    "Can't tell if chats are running on it · press Update when it is free",
  );
  expect(button("Update Host").disabled).toBe(false);
  // Waiting for chats to end is no reason to keep a person from updating now.
  await act(async () => setUpkeepNote("machine", { kind: "waiting" }));
  expect(container.textContent).toContain(
    "Chats are running on it · it updates by itself when they finish",
  );
  expect(button("Update Host").disabled).toBe(false);
  expect(button("Update all (1)")).toBeTruthy();
  await act(async () => setUpkeepNote("machine"));
  expect(container.textContent).not.toContain("by itself when they finish");
});

it("turns updates nobody asked for off and on again", async () => {
  machines = [machine];
  await render();
  const toggle = () =>
    container.querySelector<HTMLButtonElement>(
      'button[role="switch"][aria-label="Automatic updates"]',
    )!;
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(machineUpdatesOn()).toBe(true);
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("false");
  expect(machineUpdatesOn()).toBe(false);
  await act(async () => toggle().click());
  expect(toggle().getAttribute("aria-checked")).toBe("true");
  expect(machineUpdatesOn()).toBe(true);
});

it("offers no switch when no machine could be updated by itself", async () => {
  machines = [{ ...machine, endpoint: "https://home.example", ssh: undefined }];
  await render();
  expect(container.querySelector('button[role="switch"]')).toBeNull();
});

it("never offers to downgrade a newer host or reinstall a Windows host", async () => {
  machines = ["newer", "windows"].map((id) => ({ ...machine, id }));
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_host_build") return bundled;
    if (command === "remote_request") {
      const { machineId } = params as { machineId: string };
      return {
        environmentId: "env",
        providers: ["codex"],
        capabilities: ["workspace.run", "git.worktreeCreate"],
        ...(machineId === "newer"
          ? { build: { version: "0.17.0", id: "0.17.0-aaaaaaaaaaaa" } }
          : { platform: "win32", build: { version: "0.16.0" } }),
      };
    }
    return fallback(command, params);
  });
  await render();
  expect(container.textContent).toContain("Engine 0.17.0 · newer than this app");
  expect(container.textContent).not.toMatch(/update available|Update all|Update Host/);
});

it("stops the batch when a failed update cannot be confirmed ended", async () => {
  machines = [machine, { ...machine, id: "pi", name: "Pi" }];
  describeMachines({ machine: previous, pi: previous });
  await render();
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_ssh_poll") throw new Error("Lost job status");
    if (command === "remote_ssh_cancel") throw new Error("No such job");
    return fallback(command, params);
  });
  await act(async () => button("Update all (2)").click());
  await poll();
  expect(
    vi.mocked(invoke).mock.calls.filter(([cmd]) => cmd === "remote_ssh_reconnect"),
  ).toHaveLength(1);
  expect(container.textContent).toContain("Stopped the updates");
});

it("does not offer a build update when the app has no bundle", async () => {
  machines = [machine];
  describeMachines({ machine: previous }, null);
  await render();
  expect(container.textContent).toContain("Engine 0.16.0");
  expect(container.textContent).not.toMatch(
    /update available|up to date|Update all/,
  );
  expect(button("Update Host")).toBeUndefined();
});

it("keeps individual updates available after a host drops offline", async () => {
  machines = [machine];
  describeMachines({ machine: previous });
  await render();
  expect(button("Update all (1)")).toBeTruthy();
  describeMachines({ machine: "offline" });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
  expect(container.textContent).toContain("Offline");
  expect(container.textContent).toContain("Engine 0.16.0 · update available");
  expect(button("Update Host")).toBeTruthy();
  expect(button("Update all (1)")).toBeUndefined();
});

it("persists only successful SSH sightings and shows their age while offline", async () => {
  machines = [
    machine,
    { ...machine, id: "url", ssh: null },
    { ...machine, id: "wrong", environmentId: "different" },
    { ...machine, id: "unseen" },
  ];
  const hosts = { machine: bundled, unseen: "offline" } as const;
  describeMachines(hosts);
  const now = Date.now();
  await render();
  expect(container.textContent?.match(/Last seen/g)).toHaveLength(1);
  expect(container.textContent).toContain("Last seen just now");
  expect(JSON.parse(localStorage.getItem(lastSeenKey)!)).toEqual({
    machine: now,
  });
  act(() => root.unmount());
  root = createRoot(container);
  describeMachines({ machine: "offline", unseen: "offline" });
  vi.setSystemTime(now + 120_000);
  await render();
  expect(container.textContent).toContain("Last seen 2 minutes ago");
  expect(button("Update all (1)")).toBeUndefined();
  for (const [hours, text] of [
    [1, "1 hour"],
    [48, "2 days"],
  ] as const) {
    vi.setSystemTime(now + hours * 3_600_000);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(10_000);
    });
    expect(container.textContent).toContain(`Last seen ${text} ago`);
  }
  expect(JSON.parse(localStorage.getItem(lastSeenKey)!)).toEqual({
    machine: now,
  });
});

it("updates online Next SSH hosts in order, waiting through failure and keeping the error", async () => {
  const second = { ...machine, id: "pi", name: "Pi" };
  machines = [
    machine,
    { ...machine, id: "old", ssh: { target: "legacy", remotePort: 3774 } },
    { ...machine, id: "offline" },
    { ...machine, id: "url", ssh: null },
    { ...machine, id: "current" },
    second,
  ];
  describeMachines({
    machine: previous,
    offline: "offline",
    current: bundled,
    pi: previous,
  });
  const starts = () =>
    vi
      .mocked(invoke)
      .mock.calls.filter(([cmd]) => cmd === "remote_ssh_reconnect");
  await render();
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({ machineId: "old" }),
  );
  await act(async () => button("Add machine").click());
  const address = 'input[placeholder="user@my-mac-mini or an SSH alias"]';
  await fill(address, "new-laptop");
  await act(async () => button("Update all (2)").click());
  expect(button("Updating Home Mac (1 of 2)…").disabled).toBe(true);
  expect(button("Update Host").disabled).toBe(true);
  await poll();
  expect(starts()).toEqual([
    ["remote_ssh_reconnect", { machineId: machine.id, upgrade: true }],
  ]);
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_ssh_reconnect") return "second";
    if (
      command === "remote_ssh_poll" &&
      (params as { jobId: string }).jobId === "setup"
    )
      return { ...state, done: true, error: "Install failed" };
    return fallback(command, params);
  });
  await poll();
  expect(button("Updating Pi (2 of 2)…").disabled).toBe(true);
  expect(starts()).toEqual([
    ["remote_ssh_reconnect", { machineId: machine.id, upgrade: true }],
    ["remote_ssh_reconnect", { machineId: second.id, upgrade: true }],
  ]);
  state = { ...state, id: "second", done: true, machine: second };
  await poll();
  expect(container.querySelector('[role="alert"]')?.textContent).toMatch(
    /Home Mac.*Install failed/,
  );
  expect(button("Reconnect").disabled).toBe(false);
  expect(container.querySelector<HTMLInputElement>(address)?.value).toBe(
    "new-laptop",
  );
  expect(starts()).toHaveLength(2);
});

it("waits for cancellation after a failed poll before updating the next host", async () => {
  machines = [machine, { ...machine, id: "pi", name: "Pi" }];
  describeMachines({ machine: previous, pi: previous });
  await render();
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  let failed = false;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (command === "remote_ssh_poll" && !failed) {
      failed = true;
      throw new Error("Lost job status");
    }
    if (
      command === "remote_ssh_reconnect" &&
      (params as { machineId: string }).machineId === "pi"
    )
      return "second";
    if (
      command === "remote_ssh_poll" &&
      (params as { jobId: string }).jobId === "second"
    )
      return { ...state, id: "second", done: false };
    return fallback(command, params);
  });
  await act(async () => button("Update all (2)").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "setup" });
  await poll();
  expect(button("Updating Home Mac (1 of 2)…")).toBeTruthy();
  state = { ...state, done: true, error: "Connection cancelled" };
  await poll();
  expect(button("Updating Pi (2 of 2)…")).toBeTruthy();
  expect(container.querySelector('[role="alert"]')?.textContent).toContain(
    "Lost job status",
  );
});

it("starts SSH setup from Settings and makes the machine available after native pairing", async () => {
  await start();
  expect(invoke).toHaveBeenCalledWith("remote_ssh_begin", {
    target: "me@home",
    name: "",
    port: null,
  });
  expect(container.textContent).toContain("Installing host…");
  machines = [machine];
  state = { ...state, done: true, machine };
  await poll();
  expect(container.textContent).toContain("Home Mac is connected");
  expect(container.textContent).toContain("SSH · me@home");
  expect(
    container.querySelector(
      'input[placeholder="user@my-mac-mini or an SSH alias"]',
    ),
  ).toBeNull();
});

it("requires an explicit host trust answer and forwards secrets only to the native prompt", async () => {
  state.prompt = {
    id: "trust",
    message: "Host fingerprint: SHA256:example",
    confirm: true,
  };
  await start();
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_ssh_answer",
    expect.anything(),
  );
  await act(async () => button("Trust host and continue").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_answer", {
    jobId: "setup",
    promptId: "trust",
    answer: "yes",
  });
  state = {
    ...state,
    prompt: { id: "password", message: "Password:", confirm: false },
  };
  await poll();
  await fill(
    'input[aria-label="SSH password or passphrase"]',
    "secret-for-this-prompt",
  );
  await act(async () => button("Continue").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_answer", {
    jobId: "setup",
    promptId: "password",
    answer: "secret-for-this-prompt",
  });
  expect(
    container.querySelector<HTMLInputElement>(
      'input[aria-label="SSH password or passphrase"]',
    )!.value,
  ).toBe("");
});

it("keeps the SSH address after a failed install and cancels active setup when Settings closes", async () => {
  state = { ...state, done: true, error: "Host package is unavailable" };
  await start();
  expect(container.textContent).toContain("Host package is unavailable");
  expect(
    container.querySelector<HTMLInputElement>(
      'input[placeholder="user@my-mac-mini or an SSH alias"]',
    )!.value,
  ).toBe("me@home");
  state = { id: "setup", message: "Connecting…", done: false };
  await act(async () => button("Connect").click());
  await act(async () => root.unmount());
  root = createRoot(container);
  expect(invoke).toHaveBeenCalledWith("remote_ssh_cancel", { jobId: "setup" });
});

async function openRemove() {
  machines = [machine];
  await render();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Remove Home Mac"]')!
      .click(),
  );
}

it("offers an explicit host update for an SSH machine missing workspace methods", async () => {
  machines = [machine];
  await render();
  expect(container.textContent).toContain(
    "host update needed for Explorer and Changes",
  );
  expect(container.textContent).toContain("interrupts active agent turns");
  await act(async () => button("Update Host").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_reconnect", {
    machineId: machine.id,
    upgrade: true,
  });
});

// The native layer refuses requests to such a machine (MOVE_TO_NEXT_ENGINE in remote_ssh.rs).
it("offers to move a machine saved before Next had its own engine", async () => {
  machines = [{ ...machine, ssh: { target: "me@home", remotePort: 3774 } }];
  await render();
  expect(container.textContent).toContain(
    "Added by an older MonoCode · move it to the new engine to use it",
  );
  expect(container.textContent).toContain("The old engine keeps running");
  expect(button("Reconnect")).toBeUndefined();
  expect(button("Update Host")).toBeUndefined();
  await act(async () => button("Move to new engine").click());
  expect(invoke).toHaveBeenCalledWith("remote_ssh_reconnect", {
    machineId: machine.id,
    upgrade: true,
  });
});

it("removes an old-engine connection without revoking or showing Next's uninstall steps", async () => {
  machines = [{ ...machine, ssh: { target: "me@home", remotePort: 3774 } }];
  await render();
  await act(async () =>
    container
      .querySelector<HTMLButtonElement>('[aria-label="Remove Home Mac"]')!
      .click(),
  );
  expect(container.textContent).toContain("points at the old engine");
  expect(container.textContent).not.toContain("service uninstall");
  expect(button("Revoke access and remove")).toBeUndefined();
  await act(async () => button("Remove from this desktop only").click());
  expect(invoke).not.toHaveBeenCalledWith(
    "remote_request",
    expect.objectContaining({ method: "devices.revokeSelf" }),
  );
});

it("advertises every supported provider when checking a host", async () => {
  machines = [machine];
  await render();
  expect(invoke).toHaveBeenCalledWith("remote_request", {
    machineId: machine.id,
    method: "environment.describe",
    params: { supportedProviders: REMOTE_PROVIDERS },
  });
});
const requested = (method: string) =>
  vi
    .mocked(invoke)
    .mock.calls.some(
      ([command, params]) =>
        command === "remote_request" &&
        (params as { method: string }).method === method,
    );

it("explains removal and removes the saved connection without stopping or revoking", async () => {
  await openRemove();
  expect(invoke).not.toHaveBeenCalledWith("remote_disconnect", {
    machineId: "machine",
  });
  expect(container.textContent).toContain("It does not stop the host");
  expect(container.textContent).toContain(
    "leaves this desktop’s credential valid",
  );
  expect(container.textContent).toContain(
    "~/.monocode-next-host/bin/monocode-host service uninstall",
  );
  expect(container.textContent).toContain(
    "%USERPROFILE%\\.monocode-next-host\\bin\\monocode-host.cmd service uninstall",
  );
  await act(async () => button("Remove from this desktop only").click());
  expect(invoke).toHaveBeenCalledWith("remote_disconnect", {
    machineId: "machine",
  });
  expect(requested("devices.revokeSelf")).toBe(false);
  expect(
    vi
      .mocked(invoke)
      .mock.calls.some(([, params]) =>
        JSON.stringify(params ?? {}).includes('"stop"'),
      ),
  ).toBe(false);
});

it("revokes this desktop's credential before removing the connection", async () => {
  await openRemove();
  await act(async () => button("Revoke access and remove").click());
  const calls = vi
    .mocked(invoke)
    .mock.calls.map(([command, params]) =>
      command === "remote_request"
        ? (params as { method: string }).method
        : command,
    );
  expect(calls.indexOf("devices.revokeSelf")).toBeGreaterThanOrEqual(0);
  expect(calls.indexOf("remote_disconnect")).toBeGreaterThan(
    calls.indexOf("devices.revokeSelf"),
  );
  expect(container.textContent).toContain("access was revoked");
});

it("keeps the connection when the host cannot revoke its credential", async () => {
  const fallback = vi.mocked(invoke).getMockImplementation()!;
  vi.mocked(invoke).mockImplementation(async (command, params) => {
    if (
      command === "remote_request" &&
      (params as { method: string }).method === "devices.revokeSelf"
    )
      throw "Machine is unreachable";
    return fallback(command, params);
  });
  await openRemove();
  await act(async () => button("Revoke access and remove").click());
  expect(invoke).not.toHaveBeenCalledWith("remote_disconnect", {
    machineId: "machine",
  });
  expect(container.textContent).toContain("Could not revoke access");
  expect(button("Remove from this desktop only")).toBeTruthy();
});

it("does not spellcheck or autocorrect the machine name", async () => {
  await render();
  await act(async () => button("Add machine").click());
  const name = container.querySelector<HTMLInputElement>(
    'input[placeholder="Optional, e.g. Home Mac mini"]',
  )!;
  expect(name.getAttribute("spellcheck")).toBe("false");
  expect(name.getAttribute("autocorrect")).toBe("off");
  expect(name.getAttribute("autocapitalize")).toBe("off");
  expect(container.textContent).toContain("loginctl enable-linger");
  expect(container.textContent).toContain("Without systemd");
});

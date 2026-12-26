// @vitest-environment happy-dom
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import QRCode from "qrcode";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { invoke } from "@tauri-apps/api/core";
import type { HostPhoneCode, HostPhoneRight, HostPhones, RemoteMachine } from "../../connections/model/protocol";
import { usePhoneMachines } from "../model/usePhoneMachines";
import { PhonesSettings } from "./PhonesSettings";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));
vi.mock("qrcode", () => ({ default: { toDataURL: vi.fn(async () => "data:image/png;base64,qr") } }));
vi.mock("../../../platform/tauri/platform", () => ({
  IS_MAC: true, IS_WIN: false, IS_LINUX: false, MOD: "⌘", ALT: "⌥", SHIFT: "⇧",
}));

const mac: RemoteMachine = {
  id: "local-engine", name: "Local", endpoint: "", environmentId: "local",
};
const vivo: RemoteMachine = {
  id: "vivo", name: "Vivobook", endpoint: "", environmentId: "vivo",
};
const pi: RemoteMachine = {
  id: "pi", name: "Pi", endpoint: "", environmentId: "pi",
};
const old: RemoteMachine = {
  id: "old", name: "Old", endpoint: "", environmentId: "old",
  ssh: { target: "legacy", remotePort: 3774 },
};

type Call = { machineId: string; method: string; params: Record<string, unknown> };
type HeldGet = { machineId: string; resolve: (phones: HostPhones) => void };
type HeldCode = { allow: HostPhoneRight[]; resolve: (code: HostPhoneCode) => void };

let root: Root;
let container: HTMLDivElement;
let list: RemoteMachine[];
let loaded: boolean;
let able: Set<string>;
let down: Set<string>;
let store: Record<string, HostPhones>;
let calls: Call[];
let holdGets: boolean;
let held: HeldGet[];
let holdCodes: boolean;
let waiting: HeldCode[];
let getError: string;
let codeTtl: number;
let codeN: number;
let usedCount: number;
let pairOnSecond: boolean;
/** The one code that still works, as the engine keeps it. */
let openCode: string;
let spent: Map<string, { id: string; name: string }>;
let usedError: string;
let holdUsed: boolean;
let heldUsed: (() => void)[];
let failMethod: string;
let holdMethod: string;
let releases: (() => void)[];

function usePhone(secret: string, machineId = mac.id) {
  const next = store[machineId] ?? blank();
  next.phones = [{ id: "pixel", name: "Pixel", rights: ["chat", "files", "edit"], online: true }];
  store[machineId] = next;
  spent.set(secret, { id: "pixel", name: "Pixel" });
  openCode = "";
}

function blank(): HostPhones {
  return { state: "off", phones: [], hidden: [] };
}

function issued(): HostPhoneCode {
  codeN += 1;
  openCode = `secret-${codeN}`;
  return {
    link: `https://phones.example/${codeN}`,
    secret: openCode,
    // The engine's clock is an hour behind this one.
    expiresAt: Date.now() + codeTtl - 3_600_000,
    lasts: codeTtl,
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", class {
    observe() {}
    unobserve() {}
    disconnect() {}
  });
  localStorage.clear();
  list = [mac];
  loaded = true;
  able = new Set();
  down = new Set();
  store = {};
  calls = [];
  holdGets = false;
  held = [];
  holdCodes = false;
  waiting = [];
  getError = "";
  codeTtl = 60_000;
  codeN = 0;
  usedCount = 0;
  pairOnSecond = false;
  openCode = "";
  spent = new Map();
  usedError = "";
  holdUsed = false;
  heldUsed = [];
  failMethod = "";
  holdMethod = "";
  releases = [];
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  vi.mocked(QRCode.toDataURL).mockClear();
  vi.mocked(invoke).mockReset();
  vi.mocked(invoke).mockImplementation(async (command, args) => {
    if (command === "remote_machines") return list;
    if (command !== "remote_request") throw new Error(String(command));
    const { machineId, method, params } = args as {
      machineId: string; method: string; params: Record<string, unknown>;
    };
    calls.push({ machineId, method, params: params ?? {} });
    if (method === holdMethod) await new Promise<void>(resolve => releases.push(resolve));
    if (method === failMethod) throw new Error(`${method} failed`);
    if (method === "environment.describe") {
      if (down.has(machineId)) throw new Error("Offline");
      return { name: machineId, capabilities: able.has(machineId) ? ["phones"] : ["workspace.run"] };
    }
    if (method === "phones.get") {
      if (down.has(machineId)) throw new Error("Offline");
      if (getError) throw new Error(getError);
      if (holdGets) {
        return await new Promise<HostPhones>(resolve => held.push({ machineId, resolve }));
      }
      return structuredClone(store[machineId] ?? blank());
    }
    if (method === "phones.setup") {
      const next: HostPhones = { ...(store[machineId] ?? blank()), phones: [...(store[machineId]?.phones ?? [])], hidden: [] };
      if (typeof params.relay === "string") next.relay = params.relay;
      if (params.off === true) next.state = "off";
      if (params.off === false) next.state = "connected";
      if (typeof params.relay === "string" && params.off !== true) next.state = "connecting";
      store[machineId] = next;
      return structuredClone(next);
    }
    if (method === "phones.code") {
      const allow = (params.allow ?? []) as HostPhoneRight[];
      if (holdCodes) return await new Promise<HostPhoneCode>(resolve => waiting.push({ allow, resolve }));
      return issued();
    }
    if (method === "phones.used") {
      const secret = String(params.secret);
      usedCount += 1;
      if (usedError) throw new Error(usedError);
      if (pairOnSecond && usedCount >= 2 && secret === openCode) usePhone(secret, machineId);
      const answer = spent.get(secret) ?? null;
      if (holdUsed) await new Promise<void>(resolve => heldUsed.push(resolve));
      return answer;
    }
    if (method === "phones.cancel") {
      const secret = String(params.secret);
      if (secret === openCode) openCode = "";
      return spent.get(secret) ?? null;
    }
    if (method === "phones.allow") {
      const next = structuredClone(store[machineId] ?? blank());
      const phone = next.phones.find(item => item.id === params.id);
      if (!phone) throw new Error("This phone is already gone");
      const { allow = phone.rights, clients = phone.rights.includes("clients") } = params as {
        allow?: HostPhoneRight[]; clients?: boolean;
      };
      phone.rights = [...allow.filter(right => right !== "clients"), ...(clients ? ["clients" as const] : [])];
      store[machineId] = next;
      return structuredClone(next);
    }
    if (method === "phones.remove") {
      const next = store[machineId] ?? blank();
      next.phones = next.phones.filter(phone => phone.id !== params.id);
      store[machineId] = next;
      return structuredClone(next);
    }
    throw new Error(method);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
  document.querySelectorAll("[data-dialog-popover]").forEach(node => node.parentElement?.remove());
  localStorage.clear();
  vi.clearAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function button(name: string) {
  return [...document.querySelectorAll("button")].find(item =>
    item.textContent?.trim() === name || item.getAttribute("aria-label") === name) as HTMLButtonElement | undefined;
}

function status() {
  return container.querySelector<HTMLElement>('[role="status"]');
}

const sent = (method: string, machineId?: string) =>
  calls.filter(call => call.method === method && (!machineId || call.machineId === machineId));

async function settle() {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
  });
}

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

async function render(node: ReactNode = <PhonesSettings machines={list} loaded={loaded} />) {
  await act(async () => {
    root.render(node);
  });
  await settle();
}

async function typeInto(field: HTMLInputElement, value: string) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

async function pick(name: string) {
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="Computer:"]');
  if (!trigger) throw new Error("no computer menu");
  await act(async () => trigger.click());
  const option = [...document.querySelectorAll('[role="option"]')].find(item =>
    item.textContent?.includes(name)) as HTMLButtonElement | undefined;
  if (!option) throw new Error(`missing ${name}`);
  await act(async () => option.click());
  await settle();
}

function checkbox(name: string, within: ParentNode = document) {
  const named = [...within.querySelectorAll("input")].find(item => item.getAttribute("aria-label") === name);
  const label = [...within.querySelectorAll("label")].find(item => item.textContent?.includes(name));
  return named ?? label?.querySelector("input") ?? undefined;
}

async function connect() {
  await act(async () => button("Connect a phone")!.click());
  await settle();
}

it("says to update when no computer can connect a phone", async () => {
  list = [mac, vivo, old];
  down.add(vivo.id);
  await render();
  expect(container.textContent).toContain("Update MonoCode on your computers to connect a phone.");
  expect(container.textContent).toContain("Vivobook isn't answering.");
  expect(container.textContent).not.toContain("This Mac isn't answering.");
  expect(button("Connect a phone")).toBeUndefined();
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(container.querySelector('[role="status"]')).toBeNull();
  expect(sent("environment.describe").map(call => call.machineId).sort()).toEqual([mac.id, vivo.id]);
  expect(sent("phones.get")).toHaveLength(0);
  expect(calls.some(call => call.machineId === old.id)).toBe(false);
});

it("shows one computer without a computer row", async () => {
  able.add(mac.id);
  await render();
  expect(container.querySelector('[aria-label^="Computer:"]')).toBeNull();
  expect(button("Connect a phone")).toBeTruthy();
  expect(status()?.textContent).toContain("No phone connected yet.");
  expect(sent("phones.get", mac.id)).toHaveLength(1);
  expect(sent("environment.describe", mac.id)[0]?.params).toEqual({});
});

it("lists this Mac first and switches to the other computer", async () => {
  list = [vivo, mac];
  able.add(mac.id);
  able.add(vivo.id);
  store[mac.id] = {
    state: "connected", relay: "https://mac.example", hidden: [],
    phones: [{ id: "desk", name: "Desk", rights: [], online: false }],
  };
  store[vivo.id] = {
    state: "connected", relay: "https://vivo.example", hidden: [],
    phones: [{ id: "laptop", name: "Laptop", rights: ["chat"], online: true }],
  };
  await render();
  expect(container.querySelector('[aria-label="Computer: This Mac"]')).toBeTruthy();
  expect(container.textContent).toContain("Desk");
  const trigger = container.querySelector<HTMLButtonElement>('[aria-label^="Computer:"]')!;
  await act(async () => trigger.click());
  const options = [...document.querySelectorAll('[role="option"]')].map(item => item.textContent ?? "");
  expect(options[0]).toContain("This Mac");
  expect(options[1]).toContain("Vivobook");
  await act(async () => {
    ([...document.querySelectorAll('[role="option"]')].find(item =>
      item.textContent?.includes("Vivobook")) as HTMLButtonElement).click();
  });
  await settle();
  expect(container.textContent).toContain("Laptop");
  expect(container.textContent).toContain("Connected now · can read, chat and answer approvals");
  expect(container.textContent).not.toContain("Desk");
  expect(sent("phones.get", vivo.id).length).toBeGreaterThan(0);
});

it("drops a late list from the computer that is no longer chosen", async () => {
  list = [mac, vivo];
  able.add(mac.id);
  able.add(vivo.id);
  holdGets = true;
  await render();
  expect(status()).toBeNull();
  expect(held.map(item => item.machineId)).toEqual([mac.id]);
  await pick("Vivobook");
  expect(held.map(item => item.machineId)).toEqual([mac.id, vivo.id]);
  await act(async () => {
    held[0].resolve({
      state: "connected", relay: "https://mac.example", hidden: [],
      phones: [{ id: "desk", name: "Desk", rights: [], online: true }],
    });
  });
  await settle();
  expect(container.textContent).not.toContain("Desk");
  await act(async () => {
    held[1].resolve({
      state: "connected", relay: "https://vivo.example", hidden: [],
      phones: [{ id: "laptop", name: "Laptop", rights: ["files"], online: false }],
    });
  });
  await settle();
  expect(container.textContent).toContain("Laptop");
  expect(container.textContent).toContain("Not used yet · can read and open files");
  expect(container.textContent).not.toContain("Desk");
});

it("shows each status", async () => {
  able.add(mac.id);
  await render();
  expect(status()?.textContent).toContain("No phone connected yet.");
  expect(button("Switch on")).toBeUndefined();

  store[mac.id] = { state: "off", relay: "https://relay.example", phones: [], hidden: [] };
  await advance(3000);
  expect(status()?.textContent).toContain("Phones are switched off.");
  await act(async () => button("Switch on")!.click());
  await settle();
  expect(sent("phones.setup").some(call => call.params.off === false)).toBe(true);
  expect(status()?.textContent).toContain("Ready for your phone.");

  store[mac.id] = { state: "connecting", relay: "https://relay.example", phones: [], hidden: [] };
  await advance(3000);
  expect(status()?.textContent).toContain("Connecting…");

  store[mac.id] = {
    state: "connecting", relay: "https://relay.example", error: "Relay refused the connection",
    phones: [], hidden: [],
  };
  await advance(3000);
  expect(status()?.textContent).toContain("Relay refused the connection");
  expect(status()?.className).toContain("text-amber-500");
  expect(container.querySelector('[role="alert"]')).toBeNull();

  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await advance(3000);
  expect(status()?.textContent).toContain("Ready for your phone.");
  expect(status()?.className).not.toContain("text-amber-500");
});

it("describes what a phone may do", async () => {
  able.add(mac.id);
  const now = Date.now();
  const earlier = new Date("2020-03-04T12:00:00").getTime();
  store[mac.id] = {
    state: "connected", relay: "https://relay.example", hidden: [],
    phones: [
      { id: "on", name: "Online", rights: ["chat"], online: true },
      { id: "today", name: "Today", rights: ["chat", "files"], online: false, lastSeen: now },
      { id: "older", name: "Older", rights: ["chat", "files", "edit"], online: false, lastSeen: earlier },
      { id: "fresh", name: "Fresh", rights: [], online: false },
      { id: "files", name: "Files", rights: ["files"], online: false },
      { id: "edit", name: "Edit", rights: ["edit"], online: false },
      { id: "both", name: "Both", rights: ["files", "edit"], online: false },
      { id: "chat-edit", name: "ChatEdit", rights: ["chat", "edit"], online: false },
    ],
  };
  await render();
  const text = container.textContent ?? "";
  const time = new Date(now).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
  const date = new Date(earlier).toLocaleDateString();
  expect(text).toContain("Connected now · can read, chat and answer approvals");
  expect(text).toContain(`Last used ${time} · can read, chat, answer approvals and open files`);
  expect(text).toContain(
    `Last used ${date} · can read, chat, answer approvals, open, change files and delete chats`,
  );
  expect(text).toContain("Not used yet · can read");
  expect(text).toContain("Not used yet · can read and open files");
  expect(text).toContain("Not used yet · can read, change files and delete chats");
  expect(text).toContain("Not used yet · can read, open, change files and delete chats");
  expect(text).toContain("Not used yet · can read, chat, answer approvals, change files and delete chats");
});

it("removes a phone after confirm", async () => {
  able.add(mac.id);
  store[mac.id] = {
    state: "connected", relay: "https://relay.example", hidden: [],
    phones: [{ id: "pixel", name: "Pixel", rights: ["chat"], online: true }],
  };
  await render();
  await act(async () => button("Remove Pixel")!.click());
  expect(container.textContent).toContain("Remove Pixel?");
  expect(container.textContent).toContain(
    "It disconnects right away and needs a new code to connect again.",
  );
  await act(async () => button("Cancel")!.click());
  expect(sent("phones.remove")).toHaveLength(0);
  expect(container.textContent).not.toContain("Remove Pixel?");
  await act(async () => button("Remove Pixel")!.click());
  await act(async () => button("Remove phone")!.click());
  await settle();
  expect(sent("phones.remove", mac.id)[0]?.params).toEqual({ id: "pixel" });
  expect(container.textContent).not.toContain("Pixel");
});

it("checks the selected computer's queue after removing a phone, leaving idle computers alone", async () => {
  list = [mac, vivo, pi];
  able = new Set(list.map(item => item.id));
  store[vivo.id] = {
    ...blank(), state: "connected", room: "vivo-room",
    phones: [{ id: "pixel", name: "Pixel", rights: ["chat"], online: true }],
  };
  function Settings() {
    usePhoneMachines(true);
    return <PhonesSettings machines={list} loaded />;
  }
  await render(<Settings />);
  await pick("Vivobook");
  await act(async () => button("Remove Pixel")!.click());
  calls = [];
  await act(async () => button("Remove phone")!.click());
  await settle();
  expect(sent("phones.get", vivo.id)).toHaveLength(1);
  expect(sent("phones.get", pi.id)).toEqual([]);
});

it("gives a phone full control, and takes it away on every computer it is on", async () => {
  list = [mac, vivo, pi];
  able = new Set([mac.id, vivo.id]);
  down = new Set([pi.id]);
  const rights: HostPhoneRight[] = ["chat"];
  store[mac.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "mac-room",
    phones: [
      {
        id: "pixel", name: "Pixel", rights, online: true,
        machines: [{ room: "vivo-room", device: "there" }, { room: "pi-room", device: "p" }],
      },
      { id: "iphone", name: "iPhone", rights, online: true },
    ],
  };
  store[vivo.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "vivo-room",
    phones: [{ id: "there", name: "Pixel", rights, online: true }],
  };
  await render();
  await settle();
  await act(async () => checkbox("Full control for Pixel")!.click());
  await settle();
  const all = ["chat", "files", "edit", "full"];
  expect(sent("phones.allow", mac.id).map(call => call.params)).toEqual([{ id: "pixel", allow: all }]);
  expect(sent("phones.allow", vivo.id).map(call => call.params)).toEqual([{ id: "there", allow: all }]);
  expect(container.textContent).toContain("Connected now · full control");
  expect(container.textContent).toContain("Couldn't change it on Pi. Try again when it is on.");

  await act(async () => checkbox("Full control for Pixel")!.click());
  await settle();
  expect(sent("phones.allow", vivo.id)[1]?.params).toEqual({ id: "there", allow: ["chat", "files", "edit"] });
  expect(container.textContent).not.toContain("Connected now · full control");

  // A phone that is only here changes only here.
  await act(async () => checkbox("Full control for iPhone")!.click());
  await settle();
  expect(sent("phones.allow", vivo.id)).toHaveLength(2);
  expect(container.textContent).not.toContain("Couldn't change it");
});

it("shows client projects only on the computer where the person asks for it", async () => {
  list = [mac, vivo];
  able = new Set([mac.id, vivo.id]);
  const rights: HostPhoneRight[] = ["chat"];
  store[mac.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "mac-room", clients: true,
    phones: [{ id: "pixel", name: "Pixel", rights, online: true, machines: [{ room: "vivo-room", device: "there" }] }],
  };
  store[vivo.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "vivo-room",
    phones: [{ id: "there", name: "Pixel", rights: ["chat", "clients"], online: true }],
  };
  await render();
  await settle();
  const box = () => checkbox("Client projects on Pixel")!;
  expect(box().checked).toBe(false);
  await act(async () => box().click());
  await settle();
  expect(box().checked).toBe(true);
  expect(sent("phones.allow").map(({ machineId, params }) => [machineId, params])).toEqual([
    [mac.id, { id: "pixel", clients: true }],
  ]);

  // Full control changes everywhere, and leaves this as it is on each.
  await act(async () => checkbox("Full control for Pixel")!.click());
  await settle();
  expect(sent("phones.allow", mac.id)[1]?.params).toEqual({ id: "pixel", allow: ["chat", "files", "edit", "full"] });
  expect(sent("phones.allow", vivo.id)[0]?.params).toEqual({ id: "there", allow: ["chat", "files", "edit", "full"] });
  expect(box().checked).toBe(true);
  await act(async () => box().click());
  await settle();
  expect(sent("phones.allow", mac.id)[2]?.params).toEqual({ id: "pixel", clients: false });
  expect(sent("phones.allow", vivo.id)).toHaveLength(1);
});

it("offers no switch for client projects on a computer without any", async () => {
  able.add(mac.id);
  store[mac.id] = {
    ...blank(), state: "connected", relay: "https://relay.example",
    phones: [{ id: "pixel", name: "Pixel", rights: ["chat", "full"], online: true }],
  };
  await render();
  await settle();
  expect(checkbox("Full control for Pixel")).toBeTruthy();
  expect(checkbox("Client projects on Pixel")).toBeFalsy();
});

it("makes a code for full control only when asked, and says what that means", async () => {
  able.add(mac.id);
  store[mac.id] = { ...blank(), state: "connected", relay: "https://relay.example" };
  await render();
  await connect();
  const box = checkbox("Full control: add projects and use the terminal", document.querySelector('[role="dialog"]')!)!;
  expect(box.checked).toBe(false);
  await act(async () => box.click());
  await settle();
  const codes = () => sent("phones.code");
  expect(codes()[codes().length - 1]?.params).toEqual({ allow: ["chat", "files", "edit", "full"] });
  expect(document.body.textContent).toContain("Anyone who opens this code can control this computer.");
  await act(async () => checkbox("Open files")!.click());
  await settle();
  expect(codes()[codes().length - 1]?.params).toEqual({ allow: ["chat"] });
});

it("asks for a server, saves it, then shows a code", async () => {
  able.add(mac.id);
  await render();
  await connect();
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  const details = container.querySelector("details");
  expect(details?.open).toBe(true);
  expect(document.activeElement).toBe(container.querySelector('[aria-label="Server address"]'));
  expect(container.textContent).toContain("Add your server's address first.");
  expect(container.textContent).toContain("The address of your MonoCode server.");
  await typeInto(container.querySelector('[aria-label="Server address"]')!, "https://mine.example");
  await typeInto(container.querySelector('input[type="password"]')!, "join-key");
  await act(async () => button("Save")!.click());
  await settle();
  expect(sent("phones.setup")[0]?.params).toEqual({ relay: "https://mine.example", join: "join-key" });
  expect(container.querySelector<HTMLInputElement>('input[type="password"]')?.value).toBe("");
  expect(container.querySelector<HTMLInputElement>('[aria-label="Server address"]')?.value).toBe(
    "https://mine.example",
  );
  await act(async () => button("Save")!.click());
  await settle();
  const setups = sent("phones.setup");
  expect(setups[setups.length - 1]?.params).toEqual({ relay: "https://mine.example" });
  await connect();
  // Saving the address already switched phones on.
  expect(sent("phones.setup").some(call => call.params.off === false)).toBe(false);
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Connecting to the server…");
  expect(sent("phones.code")[0]?.params).toEqual({ allow: ["chat", "files", "edit"] });
  expect(document.querySelector('[role="dialog"]')?.textContent).toContain("Connect a phone to This Mac");
  expect(document.body.textContent).toContain(
    "Point your iPhone's camera at the code and open it in MonoCode.",
  );
});

it("requests a QR code with every right", async () => {
  able.add(mac.id);
  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await render();
  await connect();
  expect(sent("phones.code")[0]?.params).toEqual({ allow: ["chat", "files", "edit"] });
  expect(QRCode.toDataURL).toHaveBeenCalledWith("https://phones.example/1", expect.objectContaining({
    errorCorrectionLevel: "L",
    margin: 2,
    color: expect.objectContaining({ light: "#ffffff" }),
  }));
  expect(document.querySelector('[role="dialog"] img')?.getAttribute("src")).toBe("data:image/png;base64,qr");
});

it("asks again with chat only and drops a late code for the old rights", async () => {
  able.add(mac.id);
  holdCodes = true;
  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await render();
  await connect();
  expect(waiting.map(item => item.allow)).toEqual([["chat", "files", "edit"]]);
  await act(async () => checkbox("Open files")!.click());
  await settle();
  // Each new code stops the one before it, so the next is asked for only after this answer.
  expect(waiting.map(item => item.allow)).toEqual([["chat", "files", "edit"]]);
  await act(async () => {
    waiting[0].resolve({ link: "https://old.example/code", secret: "old-secret", expiresAt: 0, lasts: 60_000 });
  });
  await settle();
  expect(QRCode.toDataURL).not.toHaveBeenCalled();
  expect(sent("phones.cancel").map(call => call.params)).toEqual([{ secret: "old-secret" }]);
  expect(waiting.map(item => item.allow)).toEqual([["chat", "files", "edit"], ["chat"]]);
  await act(async () => {
    waiting[1].resolve({ link: "https://new.example/code", secret: "new-secret", expiresAt: 0, lasts: 60_000 });
  });
  await settle();
  expect(vi.mocked(QRCode.toDataURL).mock.calls.map(call => call[0])).toEqual(["https://new.example/code"]);
  expect(document.body.textContent).not.toContain("old-secret");
  expect(document.body.textContent).not.toContain("https://old.example/code");
  expect(document.body.textContent).toContain(
    "Anyone who opens this code can use this computer's chats. It works once.",
  );
});

it("fades the code when it expires and stops asking", async () => {
  able.add(mac.id);
  codeTtl = 5_000;
  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await render();
  await connect();
  const clock = () => document.querySelector('[data-testid="code-clock"]');
  expect(clock()?.textContent?.trim()).toBe("0:05");
  const used = () => sent("phones.used").length;
  const before = used();
  expect(before).toBeGreaterThan(0);
  await advance(5_000);
  expect(clock()?.textContent?.trim()).toBe("0:00");
  expect(document.querySelector('[role="dialog"] img')?.className).toContain("opacity-15");
  expect(button("New code")?.textContent?.trim()).toBe("New code");
  const stopped = used();
  await advance(3_000);
  expect(used()).toBe(stopped);
});

it("shows the phone that connected, switches this Mac's hub on, and refreshes the list", async () => {
  able.add(mac.id);
  pairOnSecond = true;
  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await render();
  await connect();
  const gets = sent("phones.get", mac.id).length;
  expect(document.body.textContent).not.toContain("is connected.");
  await advance(1_000);
  await settle();
  expect(document.body.textContent).toContain("Pixel is connected.");
  expect(button("Done")).toBeTruthy();
  const saved = JSON.parse(localStorage.getItem("monocode.phoneHub.v1") ?? "{}");
  expect(saved.machineId).toBe("local-engine");
  expect(saved.enabled).toBe(true);
  expect(sent("phones.get", mac.id).length).toBe(gets + 1);
  expect(container.textContent).toContain("Pixel");
  await act(async () => button("Done")!.click());
  expect(document.querySelector('[role="dialog"]')).toBeNull();
  expect(container.textContent).toContain("Pixel");
});

it("stops asking after the section unmounts", async () => {
  able.add(mac.id);
  store[mac.id] = { state: "connected", relay: "https://relay.example", phones: [], hidden: [] };
  await render();
  expect(sent("phones.get")).toHaveLength(1);
  await advance(3_000);
  expect(sent("phones.get")).toHaveLength(2);
  await connect();
  const used = sent("phones.used").length;
  expect(used).toBeGreaterThan(0);
  act(() => root.unmount());
  root = createRoot(container);
  await advance(9_000);
  expect(sent("phones.get")).toHaveLength(2);
  expect(sent("phones.used")).toHaveLength(used);
});

it("shows a failed refresh once, until a later one works", async () => {
  able.add(mac.id);
  getError = "Lost the computer";
  await render();
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Lost the computer");
  expect(status()).toBeNull();
  await advance(3_000);
  expect(container.querySelectorAll('[role="alert"]')).toHaveLength(1);
  expect(container.querySelector('[role="alert"]')?.textContent).toBe("Lost the computer");
  getError = "";
  await advance(3_000);
  expect(container.querySelector('[role="alert"]')).toBeNull();
  expect(status()?.textContent).toContain("No phone connected yet.");
});

const ready = (): HostPhones => ({
  state: "connected", relay: "https://relay.example", phones: [], hidden: [],
});
const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]');
const alerts = () => [...document.querySelectorAll('[role="alert"]')].map(item => item.textContent);
const hubSaved = () => JSON.parse(localStorage.getItem("monocode.phoneHub.v1") ?? "null");

async function open() {
  able.add(mac.id);
  store[mac.id] ??= ready();
  await render();
  await connect();
}

async function close() {
  await act(async () => button("Close")!.click());
  await settle();
}

async function release(queue: (() => void)[]) {
  await act(async () => queue.splice(0).forEach(resolve => resolve()));
  await settle();
}

it("cancels the code when the dialog closes", async () => {
  await open();
  await close();
  expect(sent("phones.cancel").map(call => call.params)).toEqual([{ secret: "secret-1" }]);
  expect(openCode).toBe("");
});

it("shows a phone that used the code just before the dialog closed", async () => {
  await open();
  usePhone("secret-1");
  await close();
  expect(container.textContent).toContain("Pixel");
  expect(hubSaved()).toMatchObject({ machineId: mac.id, enabled: true });
});

it("cancels a code that arrives after the dialog closed", async () => {
  holdMethod = "phones.code";
  await open();
  await close();
  holdMethod = "";
  await release(releases);
  expect(sent("phones.cancel").map(call => call.params)).toEqual([{ secret: "secret-1" }]);
});

it("asks for no new code when the old one was just used", async () => {
  await open();
  holdUsed = true;
  usePhone("secret-1");
  await act(async () => checkbox("Open files")!.click());
  await settle();
  expect(dialog()?.textContent).toContain("Pixel is connected.");
  expect(sent("phones.code")).toHaveLength(1);
});

it("makes a new code when the phone that used the old one has left again", async () => {
  await open();
  holdUsed = true;
  spent.set("secret-1", { id: "gone", name: "" });
  await act(async () => checkbox("Open files")!.click());
  await settle();
  expect(dialog()?.textContent).not.toContain("is connected.");
  expect(sent("phones.code")).toHaveLength(2);
});

it("makes no code nobody sees when a phone joins between two quick changes", async () => {
  await open();
  holdUsed = true;
  holdMethod = "phones.cancel";
  usePhone("secret-1");
  for (let click = 0; click < 2; click += 1) {
    await act(async () => checkbox("Open files")!.click());
    await settle();
  }
  expect(sent("phones.cancel")).toHaveLength(1);
  holdMethod = "";
  await release(releases);
  expect(dialog()?.textContent).toContain("Pixel is connected.");
  expect(sent("phones.code")).toHaveLength(1);
});

it("shows no old error under a code that is over", async () => {
  codeTtl = 3_000;
  await open();
  await advance(1_000);
  usedError = "This code is no longer valid";
  await advance(1_000);
  expect(alerts()).toEqual(["This code is no longer valid"]);
  await advance(2_000);
  expect(document.querySelector('[role="dialog"] img')?.className).toContain("opacity-15");
  expect(alerts()).toEqual([]);
});

it("counts down on its own clock, whatever the engine's says", async () => {
  codeTtl = 5_000;
  await open();
  expect(document.querySelector('[data-testid="code-clock"]')?.textContent).toBe("0:05");
  expect(sent("phones.used").length).toBeGreaterThan(0);
});

it("accepts a used answer that arrives after the deadline", async () => {
  codeTtl = 5_000;
  holdUsed = true;
  spent.set("secret-1", { id: "pixel", name: "Pixel" });
  await open();
  await advance(6_000);
  await release(heldUsed);
  expect(dialog()?.textContent).toContain("Pixel is connected.");
});

it("clears a polling error on the next good answer", async () => {
  usedError = "Lost the computer";
  await open();
  expect(alerts()).toEqual(["Lost the computer"]);
  usedError = "";
  await advance(1_000);
  expect(alerts()).toEqual([]);
  usedError = "Lost the computer";
  await advance(1_000);
  usedError = "";
  pairOnSecond = true;
  await advance(1_000);
  expect(dialog()?.textContent).toContain("Pixel is connected.");
  expect(alerts()).toEqual([]);
});

it("keeps a failed action's message through later refreshes", async () => {
  able.add(mac.id);
  store[mac.id] = { ...ready(), state: "off" };
  failMethod = "phones.setup";
  await render();
  await act(async () => button("Switch on")!.click());
  await settle();
  await advance(3_000);
  expect(alerts()).toEqual(["phones.setup failed"]);
});

it("does not let an older list undo a removal", async () => {
  able.add(mac.id);
  store[mac.id] = { ...ready(), phones: [{ id: "pixel", name: "Pixel", rights: [], online: true }] };
  await render();
  const before = structuredClone(store[mac.id]);
  holdGets = true;
  await advance(3_000);
  await act(async () => button("Remove Pixel")!.click());
  await act(async () => button("Remove phone")!.click());
  await settle();
  await act(async () => held[0].resolve(before));
  await settle();
  expect(container.textContent).not.toContain("Pixel");
});

it("keeps one computer's failure off another", async () => {
  list = [mac, vivo];
  able.add(mac.id);
  able.add(vivo.id);
  store[mac.id] = { ...ready(), state: "off" };
  holdMethod = "phones.setup";
  failMethod = "phones.setup";
  await render();
  await act(async () => button("Switch on")!.click());
  await pick("Vivobook");
  await release(releases);
  expect(alerts()).toEqual([]);
});

it("says in the dialog what the server says", async () => {
  await open();
  store[mac.id] = { ...ready(), state: "connecting" };
  await advance(3_000);
  expect(dialog()?.textContent).toContain("Connecting to the server…");
  expect(dialog()?.querySelector("img")).toBeTruthy();
  store[mac.id] = { ...ready(), state: "connecting", error: "The server refused this computer. Check its join key" };
  await advance(3_000);
  expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
    "The server refused this computer. Check its join key",
  );
  expect(dialog()?.querySelector("img")?.className).toContain("opacity-15");
});

it("asks a silent computer again, and keeps one that stops answering", async () => {
  down.add(mac.id);
  able.add(mac.id);
  await render();
  expect(container.textContent).toContain("This Mac isn't answering.");
  expect(container.textContent).not.toContain("Update MonoCode");
  down.clear();
  await advance(15_000);
  expect(button("Connect a phone")).toBeTruthy();
  expect(container.textContent).not.toContain("isn't answering.");
  store[mac.id] = ready();
  await advance(3_000);
  await connect();
  down.add(mac.id);
  list = [{ ...mac }];
  await render();
  expect(dialog()).toBeTruthy();
});

it("leaves another computer's hub on, and can switch to this Mac", async () => {
  list = [mac, vivo];
  localStorage.setItem("monocode.phoneHub.v1", JSON.stringify({ nodeId: "n", machineId: vivo.id, enabled: true }));
  pairOnSecond = true;
  await open();
  await advance(1_000);
  expect(hubSaved().machineId).toBe(vivo.id);
  expect(container.textContent).toContain("This Mac's open chats go to your phone through Vivobook.");
  await act(async () => button("Send them from this Mac instead")!.click());
  expect(hubSaved()).toMatchObject({ machineId: mac.id, enabled: true });
  expect(container.textContent).not.toContain("go to your phone through");
});

it("moves focus into the dialog and back, and announces the result", async () => {
  await open();
  expect(document.activeElement?.textContent).toBe("Connect a phone to This Mac");
  const live = dialog()!.querySelector('[role="status"]')!;
  expect(live.textContent).toBe("");
  pairOnSecond = true;
  await advance(1_000);
  expect(dialog()!.querySelector('[role="status"]')).toBe(live);
  expect(live.textContent).toBe("Pixel is connected.");
  await close();
  expect(document.activeElement).toBe(button("Connect a phone"));
});

it("asks for no new code while the old one could not be stopped", async () => {
  await open();
  failMethod = "phones.cancel";
  await act(async () => checkbox("Open files")!.click());
  await settle();
  // The old code, with more rights, may still work or have been used.
  expect(sent("phones.code")).toHaveLength(1);
  expect(dialog()!.textContent).toContain("Could not stop the last code");
  failMethod = "";
  await act(async () => button("New code")!.click());
  await settle();
  expect(dialog()!.textContent).not.toContain("Could not stop the last code");
  expect(openCode).toBe("secret-2");
});

it("shows a phone that used the code while it could not be stopped", async () => {
  await open();
  failMethod = "phones.cancel";
  await act(async () => checkbox("Open files")!.click());
  await settle();
  failMethod = "";
  usePhone("secret-1");
  await act(async () => button("New code")!.click());
  await settle();
  expect(dialog()!.textContent).toContain("Pixel is connected.");
  expect(sent("phones.code")).toHaveLength(1);
});

it("finds a phone that used the code while it could not be stopped, without a press", async () => {
  await open();
  failMethod = "phones.cancel";
  await act(async () => checkbox("Open files")!.click());
  await settle();
  failMethod = "";
  usePhone("secret-1");
  await advance(1_000);
  expect(dialog()!.textContent).toContain("Pixel is connected.");
  expect(sent("phones.code")).toHaveLength(1);
  const tries = sent("phones.cancel").length;
  await advance(80_000);
  expect(sent("phones.cancel")).toHaveLength(tries);
});

it("keeps trying to stop a closed dialog's code for as long as it works", async () => {
  await open();
  failMethod = "phones.cancel";
  await close();
  await advance(4 * 60_000);
  failMethod = "";
  await advance(60_000);
  expect(openCode).toBe("");
});

it("tries again to stop the code after the dialog closed", async () => {
  await open();
  failMethod = "phones.cancel";
  await close();
  expect(openCode).toBe("secret-1");
  await advance(1_000);
  expect(openCode).toBe("secret-1");
  failMethod = "";
  await advance(4_000);
  expect(openCode).toBe("");
  expect(sent("phones.cancel")).toHaveLength(3);
  await advance(80_000);
  expect(sent("phones.cancel")).toHaveLength(3);
});

it("still announces a phone when the first cancel failed and no new code came", async () => {
  await open();
  failMethod = "phones.cancel";
  await act(async () => checkbox("Open files")!.click());
  await settle();
  failMethod = "";
  usePhone("secret-1");
  await close();
  expect(container.textContent).toContain("Pixel");
  expect(hubSaved()).toMatchObject({ machineId: mac.id, enabled: true });
});

it("asks for a reopened dialog's code only after the closed one's", async () => {
  holdCodes = true;
  await open();
  await close();
  await connect();
  expect(waiting).toHaveLength(1);
  await act(async () => waiting[0].resolve(issued()));
  await settle();
  expect(sent("phones.cancel").map(call => call.params)).toEqual([{ secret: "secret-1" }]);
  expect(waiting).toHaveLength(2);
  await act(async () => waiting[1].resolve(issued()));
  await settle();
  expect(openCode).toBe("secret-2");
});

it("finds a phone that joined in the code's last second", async () => {
  codeTtl = 5_000;
  await open();
  await advance(4_500);
  usePhone("secret-1");
  await advance(500);
  expect(dialog()?.textContent).toContain("Pixel is connected.");
});

it("says which other computers a phone is on, and that removing it counts for those too", async () => {
  list = [mac, vivo, old];
  able = new Set([mac.id, vivo.id]);
  const phone = { rights: ["chat", "files", "edit"] as HostPhoneRight[], online: true };
  store[mac.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "mac-room",
    phones: [
      { ...phone, id: "pixel", name: "Pixel", machines: [{ room: "vivo-room", device: "there" }, { room: "gone", device: "x" }] },
      { ...phone, id: "iphone", name: "iPhone" },
      { ...phone, id: "ipad", name: "iPad", machines: [{ room: "vivo-room", device: "left" }] },
    ],
  };
  store[vivo.id] = {
    ...blank(), state: "connected", relay: "https://relay.example", room: "vivo-room",
    phones: [{ ...phone, id: "there", name: "Pixel" }],
  };
  const changed = vi.fn();
  window.addEventListener("monocode:phone-machines", changed);
  await render();
  await settle();
  expect(container.textContent?.match(/Also on Vivobook/g)).toHaveLength(1);
  expect(container.textContent).toContain("Update MonoCode on Old first.");

  await act(async () => button("Remove iPhone")!.click());
  expect(container.textContent).not.toContain("removed from your other computers");
  await act(async () => button("Remove Pixel")!.click());
  expect(container.textContent).toContain("It is removed from your other computers too.");
  await act(async () => button("Remove phone")!.click());
  await settle();
  expect(changed).toHaveBeenCalledOnce();

  await act(async () => button("Connect a phone")!.click());
  await settle();
  const dialog = () => document.querySelector('[role="dialog"]')?.textContent;
  expect(dialog()).toContain("Your other computers connect too, once they are on.");
  await act(async () => checkbox("Connect phones to my other computers too")!.click());
  expect(localStorage.getItem("monocode.phoneMachines.off")).toBe("1");
  expect(dialog()).not.toContain("Your other computers");
  expect(container.textContent).not.toContain("Update MonoCode on Old");
  window.removeEventListener("monocode:phone-machines", changed);
});

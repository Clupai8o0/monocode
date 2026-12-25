import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostPhonePlace, HostPhones, HostPhoneUse, RemoteMachine } from "../../connections/model/protocol";
import { inTurn, showsCode } from "./codeTurns";
import { PhoneMachines } from "./phoneMachines";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const machine = (id: string, engine?: string): RemoteMachine => ({
  id, name: id, endpoint: "", environmentId: id, ...(engine ? { ssh: { target: id, remotePort: 1, engine } } : {}),
});
const mac = machine("local-engine");
const pi = machine("pi", "next");
const cloud = machine("cloud", "next");

type Engine = HostPhones & { capabilities?: string[]; removals: HostPhonePlace[] };
let engines: Record<string, Engine>;
let down: Set<string>;
let calls: string[];
let offers: { id: string; link: string; lasts: number }[];
let looks: PhoneMachines;
let codes: number;
let used: HostPhoneUse;

const phone = (id: string, online = true, machines?: string[]): HostPhones["phones"][number] =>
  ({ id, name: id, rights: ["chat"], online, ...(machines ? { machines } : {}) });
const engine = (room: string, phones: HostPhones["phones"] = [], extra: Partial<Engine> = {}): Engine =>
  ({ state: "connected", relay: "https://relay.example", room, phones, hidden: [], removals: [], ...extra });
const unset = (): Engine => ({ state: "off", phones: [], hidden: [], removals: [] });

async function ask<T>(id: string, method: string, params: object): Promise<T> {
  calls.push(`${id} ${method}`);
  const own = engines[id];
  if (down.has(id)) throw new Error("No answer");
  const given = params as Record<string, string>;
  switch (method) {
    case "environment.describe":
      return { capabilities: own.capabilities ?? ["phones"] } as T;
    case "phones.setup":
      Object.assign(own, { relay: given.relay, room: `${id}-room`, state: "connecting" });
      setTimeout(() => {
        own.state = "connected";
      }, 2_500);
      break;
    case "phones.code":
      codes += 1;
      return { link: `${id}-link-${codes}`, secret: `${id}-secret`, expiresAt: 0, lasts: 300_000 } as T;
    case "phones.cancel":
      return used as T;
    case "phones.offer":
      if (!own.phones.some(item => item.id === given.id)) throw new Error("This phone is already gone");
      offers.push(params as typeof offers[number]);
      break;
    case "phones.remove":
      own.phones = own.phones.filter(item => item.id !== given.id);
      break;
    case "phones.removed":
      own.removals = own.removals.filter(item => item.room !== given.room || item.device !== given.device);
      break;
  }
  return structuredClone(own) as T;
}

const asked = (method: string) => calls.filter(call => call.endsWith(` ${method}`));
async function round(machines = [mac, pi], share = true) {
  calls = [];
  const done = looks.round(machines, share);
  await vi.advanceTimersByTimeAsync(5_000);
  return await done;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  engines = { "local-engine": engine("mac-room", [phone("iphone")]), pi: engine("pi-room"), cloud: unset() };
  down = new Set();
  calls = [];
  offers = [];
  codes = 0;
  used = null;
  looks = new PhoneMachines(ask);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it("passes a code of every other computer on, and sets one up that never had a phone", async () => {
  expect(await round([mac, pi, cloud])).toBe(true);
  expect(offers).toEqual([
    { id: "iphone", link: "pi-link-1", lasts: 300_000 },
    { id: "iphone", link: "cloud-link-2", lasts: 300_000 },
  ]);
  expect(engines.cloud.relay).toBe("https://relay.example");
  expect(engines["local-engine"].relay).toBe("https://relay.example");

  // The phone has both now, so only this computer is asked from here on.
  engines["local-engine"].phones[0].machines = ["pi-room", "cloud-room"];
  await round([mac, pi, cloud]);
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("makes no second code while the first one still works, and later ones less and less often", async () => {
  await round();
  await round();
  expect(offers).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(2);
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(3);

  // Opened again: that is a new chance.
  engines["local-engine"].phones[0].online = false;
  await round();
  engines["local-engine"].phones[0].online = true;
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(4);
});

it("gives a second phone its code once the first one has used its own", async () => {
  engines["local-engine"].phones.push(phone("ipad"));
  await round();
  await round();
  expect(offers.map(offer => offer.id)).toEqual(["iphone"]);
  engines["local-engine"].phones[0].machines = ["pi-room"];
  await round();
  expect(offers.map(offer => offer.id)).toEqual(["iphone", "ipad"]);
});

it("leaves a computer alone that is off, switched off on purpose, or too old", async () => {
  down.add("pi");
  engines.cloud = engine("cloud-room", [], { state: "off" });
  engines.old = engine("old-room", [], { capabilities: ["sessions"] });
  const machines = [mac, pi, cloud, machine("old", "next"), machine("older", "3774")];
  await round(machines);
  expect(offers).toEqual([]);
  expect(asked("phones.setup")).toEqual([]);
  expect(calls.filter(call => call.startsWith("older"))).toEqual([]);
  await round(machines);
  expect(calls).toEqual(["local-engine phones.get"]);

  down.clear();
  await vi.advanceTimersByTimeAsync(120_000);
  await round(machines);
  expect(offers.map(offer => offer.link)).toEqual(["pi-link-1"]);
});

it("looks again at once when the person changed something", async () => {
  down.add("pi");
  await round();
  down.clear();
  looks.wake();
  await round();
  expect(offers).toHaveLength(1);
});

it("takes a removed phone off the other computers, also when sharing is off", async () => {
  engines["local-engine"].phones = [];
  engines["local-engine"].removals = [
    { room: "pi-room", device: "there" }, { room: "pi-room", device: "gone" }, { room: "unknown", device: "x" },
  ];
  engines.pi.phones = [phone("there"), phone("other")];
  expect(await round([mac, pi], false)).toBe(true);
  expect(engines.pi.phones.map(item => item.id)).toEqual(["other"]);
  expect(asked("phones.remove")).toHaveLength(1);
  expect(engines["local-engine"].removals).toEqual([{ room: "unknown", device: "x" }]);
  expect(offers).toEqual([]);

  // Nothing left for the Pi, so it is not asked again.
  await round([mac, pi], false);
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("stops the code of a phone that was removed, also when it was already used", async () => {
  await round();
  engines["local-engine"].phones = [];
  engines.pi.phones = [phone("there"), phone("other")];
  used = { id: "there", name: "iphone" };
  await round();
  expect(asked("phones.cancel")).toEqual(["pi phones.cancel"]);
  expect(engines.pi.phones.map(item => item.id)).toEqual(["other"]);
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("passes nothing on when the person doesn't want it, or phones are switched off here", async () => {
  await round([mac, pi], false);
  engines["local-engine"].state = "off";
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
  expect(offers).toEqual([]);
});

it("does not stop a code that is on the screen, and waits for what its dialog still does", async () => {
  const closed = showsCode("pi");
  await round();
  expect(asked("phones.code")).toEqual([]);
  closed();
  let finish = () => {};
  void inTurn("pi", () => new Promise<void>(resolve => {
    finish = resolve;
  }));
  const looking = round();
  await vi.advanceTimersByTimeAsync(100);
  expect(asked("phones.code")).toEqual([]);
  finish();
  await looking;
  expect(offers).toHaveLength(1);
});

it("stops the code again when it could not be passed on", async () => {
  const get = engines["local-engine"];
  looks = new PhoneMachines(async (id, method, params) => {
    if (method === "phones.offer") get.phones = [];
    return ask(id, method, params);
  });
  await round();
  expect(asked("phones.cancel")).toEqual(["pi phones.cancel"]);
});

it("asks nobody when there is no other computer", async () => {
  expect(await round([mac])).toBe(false);
  expect(calls).toEqual([]);
});

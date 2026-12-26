import { readdirSync, readFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { HostPhoneClue, HostPhoneRight, HostPhones, RemoteMachine } from "../../connections/model/protocol";
import { inTurn, showsCode } from "./codeTurns";
import { allowOnOthers, PhoneMachines } from "./phoneMachines";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn() }));

const machine = (id: string, engine?: string): RemoteMachine => ({
  id, name: id, endpoint: "", environmentId: id, ...(engine ? { ssh: { target: id, remotePort: 1, engine } } : {}),
});
const mac = machine("local-engine");
const pi = machine("pi", "next");
const cloud = machine("cloud", "next");

type Engine = HostPhones & { capabilities?: string[]; removals: HostPhoneClue[] };
/** What became of a code: the phone that used it, null while it waits. Gone means it was stopped. */
type Code = { secret: string; used: string | null };
let engines: Record<string, Engine>;
let codes: Record<string, Code[]>;
let down: Set<string>;
let calls: string[];
let offers: { id: string; link: string }[];
let looks: PhoneMachines;
let sharing: boolean;

const phone = (id: string, online = true): HostPhones["phones"][number] => ({ id, name: id, rights: ["chat"], online });
const engine = (room: string, phones: HostPhones["phones"] = [], extra: Partial<Engine> = {}): Engine =>
  ({ state: "connected", relay: "https://relay.example", room, phones, hidden: [], removals: [], ...extra });
const unset = (): Engine => ({ state: "off", phones: [], hidden: [], removals: [] });
const same = (a: HostPhoneClue, b: HostPhoneClue) => a.room === b.room &&
  ("code" in a ? "code" in b && a.code === b.code : "device" in b && a.device === b.device);
const here = () => engines["local-engine"];
const iphone = () => here().phones.find(({ id }) => id === "iphone")!;

/** Answers like the engines do, as far as the loop can tell. */
async function ask<T>(id: string, method: string, params: object): Promise<T> {
  calls.push(`${id} ${method}`);
  const own = engines[id];
  if (down.has(id)) throw new Error("No answer");
  const given = params as Record<string, string> & {
    clue: HostPhoneClue; lasts: number; guess?: true; allow: HostPhoneRight[];
  };
  const made = codes[id] ??= [];
  switch (method) {
    case "environment.describe":
      return { capabilities: own.capabilities ?? ["phones"] } as T;
    case "phones.setup":
      Object.assign(own, { relay: given.relay, room: `${id}-room`, state: "connecting" });
      setTimeout(() => {
        own.state = "connected";
      }, 2_500);
      break;
    case "phones.code": {
      codes[id] = [...made.filter(code => code.used), { secret: `${id}-code-${made.length + 1}`, used: null }];
      const { secret } = codes[id].at(-1)!;
      return { link: secret, secret, expiresAt: 0, lasts: 300_000 } as T;
    }
    case "phones.cancel": {
      const used = made.find(code => code.secret === given.secret)?.used;
      codes[id] = made.filter(code => code.used || code.secret !== given.secret);
      return (used ? { id: used, name: own.phones.some(item => item.id === used) ? used : "" } : null) as T;
    }
    case "phones.offer": {
      const target = own.phones.find(item => item.id === given.id);
      if (!target) throw new Error("This phone is already gone");
      if (String(target.rights) !== String(given.allow)) throw new Error("This phone may do something else now");
      offers.push({ id: given.id, link: given.link });
      const room = Object.values(engines).find(other => given.link.startsWith(other.room!.replace("-room", "")))!.room!;
      target.unsure = [...target.unsure ?? [], { room, code: given.link, until: Date.now() + given.lasts }];
      break;
    }
    case "phones.checked": {
      const target = own.phones.find(item => item.id === given.id);
      if (!target) break;
      target.unsure = target.unsure?.filter(clue => !same(clue, given.clue));
      if (given.device) {
        const known = target.machines?.find(({ device }) => device === given.device);
        if (known && (given.guess || !known.guess)) break;
        const guess = given.guess ? { guess: true as const } : {};
        target.machines = [...target.machines?.filter(place => place !== known) ?? [],
          { room: given.clue.room, device: given.device, ...guess }];
      }
      break;
    }
    case "phones.allow": {
      const target = own.phones.find(item => item.id === given.id);
      if (!target) throw new Error("This phone is already gone");
      target.rights = given.allow;
      break;
    }
    case "phones.remove":
      if (!own.phones.some(item => item.id === given.id)) throw new Error("This phone is already gone");
      own.phones = own.phones.filter(item => item.id !== given.id);
      break;
    case "phones.removed":
      own.removals = own.removals.filter(clue => !same(clue, given.clue));
      break;
  }
  return structuredClone(own) as T;
}

/** The phone connects with the newest code, and says so here unless it keeps that to itself. */
function join(id: string, device: string, says: HostPhones["phones"][number] | null) {
  codes[id].at(-1)!.used = device;
  engines[id].phones.push(phone(device));
  if (says) says.unsure = [...says.unsure ?? [], { room: engines[id].room!, device }];
}

/** Removed in Settings: what is known of it goes to the removals. */
function remove(id: string) {
  const gone = here().phones.find(item => item.id === id)!;
  here().phones = here().phones.filter(item => item !== gone);
  here().removals.push(...gone.machines ?? [], ...gone.unsure ?? []);
}

const asked = (method: string) => calls.filter(call => call.endsWith(` ${method}`));
const ids = (id: string) => engines[id].phones.map(item => item.id);
async function round(machines = [mac, pi]) {
  calls = [];
  const done = looks.round(machines, () => sharing);
  await vi.advanceTimersByTimeAsync(5_000);
  return await done;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
  engines = { "local-engine": engine("mac-room", [phone("iphone")]), pi: engine("pi-room"), cloud: unset() };
  codes = {};
  down = new Set();
  calls = [];
  offers = [];
  sharing = true;
  looks = new PhoneMachines(ask);
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

it("passes a code of every other computer on, and sets one up that never had a phone", async () => {
  expect(await round([mac, pi, cloud])).toBe(true);
  expect(offers).toEqual([{ id: "iphone", link: "pi-code-1" }, { id: "iphone", link: "cloud-code-1" }]);
  expect(engines.cloud.relay).toBe("https://relay.example");
  expect(here().relay).toBe("https://relay.example");

  // The phone says that it has both, and they say so too. From here on only this computer is asked.
  join("pi", "on-pi", iphone());
  join("cloud", "on-cloud", iphone());
  await round([mac, pi, cloud]);
  expect(iphone().machines).toEqual([{ room: "pi-room", device: "on-pi" }, { room: "cloud-room", device: "on-cloud" }]);
  expect(iphone().unsure).toEqual([]);
  await round([mac, pi, cloud]);
  expect(calls).toEqual(["local-engine phones.get"]);
  expect(offers).toHaveLength(2);
});

it("makes no second code while the first one still works, and later ones less and less often", async () => {
  await round();
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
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
  iphone().online = false;
  await round();
  iphone().online = true;
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(4);
});

it("goes on where it was after the window was closed", async () => {
  await round();
  looks = new PhoneMachines(ask);
  await round();
  expect(offers).toHaveLength(1);
  join("pi", "on-pi", iphone());
  await vi.advanceTimersByTimeAsync(300_000);
  looks = new PhoneMachines(ask);
  await round();
  expect(iphone().machines).toEqual([{ room: "pi-room", device: "on-pi" }]);
  expect(offers).toHaveLength(1);
});

it("gives another code to a phone that was stopped halfway and doesn't know it is there", async () => {
  await round();
  join("pi", "halfway", null);
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(iphone().machines).toEqual([{ room: "pi-room", device: "halfway", guess: true }]);
  expect(offers).toHaveLength(2);
  // It was there all along, and says so now.
  iphone().unsure!.push({ room: "pi-room", device: "halfway" });
  await round();
  expect(iphone()).toMatchObject({ machines: [{ room: "pi-room", device: "halfway" }], unsure: [] });
  expect(iphone().machines![0]).not.toHaveProperty("guess");
  await vi.advanceTimersByTimeAsync(900_000);
  await round();
  expect(offers).toHaveLength(2);
});

it("doesn't take a phone back to a computer it left before anyone looked", async () => {
  await round();
  join("pi", "on-pi", null);
  engines.pi.phones = [];
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(iphone().machines).toEqual([{ room: "pi-room", device: "on-pi" }]);
  await vi.advanceTimersByTimeAsync(900_000);
  await round();
  expect(offers).toHaveLength(1);

  // Removed here then: there is nothing left to take off there.
  remove("iphone");
  await round();
  expect(here().removals).toEqual([]);
  expect(asked("phones.remove")).toEqual([]);
});

it("gives a second phone its code once the first one has used its own, and takes turns after that", async () => {
  here().phones.push(phone("ipad"));
  await round();
  await round();
  expect(offers.map(offer => offer.id)).toEqual(["iphone"]);
  await vi.advanceTimersByTimeAsync(600_000);
  await round();
  expect(offers.map(offer => offer.id)).toEqual(["iphone", "ipad"]);
  join("pi", "ipad-there", here().phones[1]);
  await vi.advanceTimersByTimeAsync(600_000);
  await round();
  expect(offers.map(offer => offer.id)).toEqual(["iphone", "ipad", "iphone"]);
});

it("doesn't let a phone that left with its code hold up another one", async () => {
  await round();
  iphone().online = false;
  here().phones.push(phone("ipad"));
  await round();
  expect(offers.map(({ id }) => id)).toEqual(["iphone", "ipad"]);
  join("pi", "ipad-on-pi", here().phones[1]);
  iphone().online = true;
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers.map(({ id }) => id)).toEqual(["iphone", "ipad", "iphone"]);
});

it("doesn't believe a phone that names a place it isn't at", async () => {
  await round();
  iphone().unsure!.push({ room: "pi-room", device: "long-gone" });
  await round();
  expect(iphone().machines).toBeUndefined();
  // Its code still counts: it may find out by itself that it was removed there.
  expect(iphone().unsure).toHaveLength(1);
  expect(asked("phones.cancel")).toEqual([]);
  await vi.advanceTimersByTimeAsync(300_000);
  await round();
  expect(offers).toHaveLength(2);
});

it("stops a code the phone doesn't need, because it is there already", async () => {
  engines.pi.phones = [phone("by-hand")];
  await round();
  iphone().unsure!.push({ room: "pi-room", device: "by-hand" });
  await round();
  expect(asked("phones.cancel")).toEqual(["pi phones.cancel"]);
  expect(iphone()).toMatchObject({ machines: [{ room: "pi-room", device: "by-hand" }], unsure: [] });
  expect(codes.pi).toEqual([]);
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
  expect(offers.map(offer => offer.link)).toEqual(["pi-code-1"]);
});

it("doesn't set a computer up that needs a join key first", async () => {
  here().join = true;
  await round([mac, pi, cloud]);
  expect(asked("phones.setup")).toEqual([]);
  expect(offers.map(offer => offer.link)).toEqual(["pi-code-1"]);
});

it("looks again at once when the person changed something, also during a look", async () => {
  down.add("pi");
  await round();
  down.clear();
  looks.wake();
  await round();
  expect(offers).toHaveLength(1);

  engines.pi = engine("pi-room", [], { state: "connecting" });
  await vi.advanceTimersByTimeAsync(600_000);
  const slow = looks.round([mac, pi], () => sharing);
  await vi.advanceTimersByTimeAsync(3_000);
  looks.wake();
  await vi.advanceTimersByTimeAsync(10_000);
  await slow;
  engines.pi.state = "connected";
  await round();
  expect(offers).toHaveLength(2);
});

it("takes a removed phone off the other computers, also when sharing is off", async () => {
  sharing = false;
  here().phones = [];
  here().removals = [
    { room: "pi-room", device: "there" }, { room: "pi-room", device: "gone" }, { room: "unknown", device: "x" },
  ];
  engines.pi.phones = [phone("there"), phone("other")];
  expect(await round()).toBe(true);
  expect(ids("pi")).toEqual(["other"]);
  expect(asked("phones.remove")).toHaveLength(1);
  expect(here().removals).toEqual([{ room: "unknown", device: "x" }]);
  expect(offers).toEqual([]);
  // The one left belongs to a computer that isn't in the list, so there is no hurry any more.
  expect(await round()).toBe(false);
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("finishes a server's removals here and elsewhere on startup, then leaves it alone", async () => {
  sharing = false;
  engines.cloud = engine("cloud-room", [phone("there"), phone("other")]);
  codes.cloud = [{ secret: "used", used: "there" }, { secret: "waiting", used: null }];
  engines.pi.removals = [
    { room: "mac-room", device: "iphone" },
    { room: "cloud-room", code: "used", until: 0 },
    { room: "cloud-room", code: "waiting", until: 0 },
  ];
  await round([mac, pi, cloud]);
  expect(ids(mac.id)).toEqual([]);
  expect(ids(cloud.id)).toEqual(["other"]);
  expect(codes.cloud).toEqual([{ secret: "used", used: "there" }]);
  expect(engines.pi.removals).toEqual([]);
  expect(asked("phones.removed")).toEqual(Array(3).fill("pi phones.removed"));
  expect(await round([mac, pi, cloud])).toBe(false);
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("looks again where Settings removed a phone and retries when the target returns", async () => {
  here().phones = [];
  engines.cloud = engine("cloud-room", [phone("there")]);
  const machines = [mac, pi, cloud];
  await round(machines);
  engines.pi.removals = [{ room: "cloud-room", device: "there" }];
  down.add(cloud.id);
  looks.wake(pi.id);
  expect(await round(machines)).toBe(true);
  expect(engines.pi.removals).toHaveLength(1);
  expect(asked("phones.removed")).toEqual([]);
  down.clear();
  await vi.advanceTimersByTimeAsync(120_000);
  await round(machines);
  expect(ids(cloud.id)).toEqual([]);
  expect(engines.pi.removals).toEqual([]);
});

it("lets two windows finish the same removal without treating the other as a failure", async () => {
  engines.pi.removals = [{ room: "mac-room", device: "iphone" }];
  const other = new PhoneMachines(ask);
  await Promise.all([looks, other].map(window => window.round([mac, pi], () => true)));
  expect(ids(mac.id)).toEqual([]);
  expect(engines.pi.removals).toEqual([]);
  expect(offers).toEqual([]);
  expect(console.warn).not.toHaveBeenCalled();
});

it("checks a local pairing made after the first look but before the server queued its removal", async () => {
  here().phones = [];
  looks = new PhoneMachines(async (id, method, params) => {
    if (id === pi.id && method === "phones.get") {
      here().phones = [phone("just-joined")];
      engines.pi.removals = [{ room: "mac-room", device: "just-joined" }];
    }
    return ask(id, method, params);
  });
  await round();
  expect(ids(mac.id)).toEqual([]);
  expect(engines.pi.removals).toEqual([]);
});

it("keeps a further removal queued while the window wakes up", async () => {
  here().phones = [];
  engines.pi.phones = [phone("there")];
  engines.cloud = engine("cloud-room", [phone("also-there")]);
  looks = new PhoneMachines(async (id, method, params) => {
    if (id === pi.id && method === "phones.remove") {
      engines.pi.removals = [{ room: "cloud-room", device: "also-there" }];
      looks.wake(cloud.id);
    }
    return ask(id, method, params);
  });
  await round([mac, pi, cloud]);
  here().removals = [{ room: "pi-room", device: "there" }];
  await round([mac, pi, cloud]);
  await round([mac, pi, cloud]);
  expect(ids(cloud.id)).toEqual([]);
  expect(engines.pi.removals).toEqual([]);
});

it.each([false, true])("doesn't let a late acknowledgement hide a new removal (woken: %s)", async woken => {
  here().phones = [];
  here().removals = [{ room: "pi-room", device: "there" }];
  engines.pi.phones = [phone("there")];
  engines.pi.removals = [{ room: "cloud-room", device: "gone" }];
  engines.cloud = engine("cloud-room", [phone("next")]);
  looks = new PhoneMachines(async (id, method, params) => {
    if (id === pi.id && method === "phones.remove") {
      if (woken) looks.wake(pi.id);
      await new Promise(resolve => setTimeout(resolve, 100));
      engines.pi.removals.push({ room: "cloud-room", device: "next" });
    }
    const answer = await ask(id, method, params);
    if (id === pi.id && method === "phones.removed") {
      await new Promise(resolve => setTimeout(resolve, 200));
    }
    return answer as never;
  });
  await round([mac, pi, cloud]);
  await round([mac, pi, cloud]);
  expect(ids(cloud.id)).toEqual([]);
  expect(engines.pi.removals).toEqual([]);
});

it.each([[mac.id, "phones.remove"], [pi.id, "phones.removed"]])("continues elsewhere when %s fails %s", async (host, failed) => {
  engines.pi.removals = [{ room: "mac-room", device: "iphone" }];
  engines.cloud = engine("cloud-room", [phone("there")]);
  here().removals = [{ room: "cloud-room", device: "there" }];
  looks = new PhoneMachines(async (id, method, params) => {
    if (id === host && method === failed) throw new Error("Lost connection");
    return ask(id, method, params);
  });
  await looks.round([mac, pi, cloud], () => true);
  expect(engines.pi.removals).toHaveLength(1);
  expect(ids(cloud.id)).toEqual([]);
  expect(offers).toEqual([]);
});

it("removes a phone everywhere that never said it used its code", async () => {
  engines.pi.phones = [phone("other")];
  await round();
  join("pi", "quiet", null);
  remove("iphone");
  await round();
  expect(ids("pi")).toEqual(["other"]);
  expect(here().removals).toEqual([]);
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("clears up after a phone that used its code, left there, and was then removed here", async () => {
  await round();
  join("pi", "on-pi", null);
  engines.pi.phones = [];
  remove("iphone");
  await round();
  expect(here().removals).toEqual([]);
  expect(asked("phones.remove")).toEqual([]);
});

it("stops the waiting code of a phone that was removed", async () => {
  await round();
  remove("iphone");
  await round();
  expect(codes.pi).toEqual([]);
  expect(asked("phones.remove")).toEqual([]);
  expect(here().removals).toEqual([]);
});

it("passes nothing on when the person doesn't want it, or phones are switched off here", async () => {
  sharing = false;
  await round();
  sharing = true;
  here().state = "off";
  await round();
  expect(calls).toEqual(["local-engine phones.get"]);
  expect(offers).toEqual([]);
});

it("stops what was passed on when the person switches it off", async () => {
  await round();
  sharing = false;
  await round();
  expect(codes.pi).toEqual([]);
  expect(iphone().unsure).toEqual([]);

  // Switched off while the other computer was still connecting.
  sharing = true;
  engines.pi.state = "connecting";
  await vi.advanceTimersByTimeAsync(600_000);
  const looking = looks.round([mac, pi], () => sharing);
  await vi.advanceTimersByTimeAsync(1_500);
  sharing = false;
  engines.pi.state = "connected";
  await vi.advanceTimersByTimeAsync(5_000);
  await looking;
  expect(offers).toHaveLength(1);
});

it("sets no computer up once the person switched it off", async () => {
  engines.pi = unset();
  looks = new PhoneMachines(async (id, method, params) => {
    if (method === "environment.describe") sharing = false;
    return await ask(id, method, params);
  });
  await round();
  expect(asked("phones.setup")).toEqual([]);
  expect(engines.pi.state).toBe("off");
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

it("sees a code that another window shows", async () => {
  const held: string[] = [];
  vi.stubGlobal("navigator", { locks: {
    query: async () => ({ held: held.map(name => ({ name })) }),
    request: async (name: string, ...rest: unknown[]) => {
      held.push(name);
      await (rest.at(-1) as () => unknown)();
      held.splice(held.indexOf(name), 1);
    },
  } });
  const closed = showsCode("pi");
  vi.resetModules();
  const elsewhere = await import("./codeTurns");
  expect(await elsewhere.codeShown("pi")).toBe(true);
  expect(await elsewhere.codeShown("cloud")).toBe(false);
  closed();
  await vi.advanceTimersByTimeAsync(0);
  expect(await elsewhere.codeShown("pi")).toBe(false);
});

it("stops the code again when it could not be passed on", async () => {
  looks = new PhoneMachines(async (id, method, params) => {
    if (method === "phones.offer") here().phones = [];
    return ask(id, method, params);
  });
  await round();
  expect(asked("phones.cancel")).toEqual(["pi phones.cancel"]);
  expect(codes.pi).toEqual([]);
});

it("passes no code on with rights that were just taken away", async () => {
  looks = new PhoneMachines(async (id, method, params) => {
    const answer = await ask(id, method, params);
    if (method === "phones.code") iphone().rights = [];
    return answer as never;
  });
  await round();
  expect(offers).toEqual([]);
  expect(codes.pi).toEqual([]);
});

it("leaves a phone that was added there by hand after it was removed here", async () => {
  here().phones = [];
  const at = Date.now() - 60_000;
  here().removals = [
    { room: "pi-room", device: "before", at }, { room: "pi-room", device: "after", at }, { room: "pi-room", device: "old" },
    { room: "pi-room", device: "odd", at }, { room: "pi-room", code: "pi-code-1", until: at + 20_000, at },
    { room: "pi-room", code: "pi-code-2", until: at + 20_000, at },
  ] as HostPhones["removals"] & {};
  codes.pi = [{ secret: "pi-code-1", used: "passed-on" }, { secret: "pi-code-2", used: "scanned" }];
  engines.pi.phones = [
    { ...phone("before"), age: 61_000 }, { ...phone("after"), age: 59_000 }, { ...phone("old"), age: 1 },
    // Its clock was set back since, so nothing is known.
    { ...phone("odd"), age: -5 },
    // The first came while its code still worked, the second later, so with another code.
    { ...phone("passed-on"), age: 45_000 }, { ...phone("scanned"), age: 35_000 },
  ];
  await round();
  expect(ids("pi")).toEqual(["after", "scanned"]);
  expect(here().removals).toEqual([]);
});

it("doesn't count time waiting for a reply as time since the phone was removed", async () => {
  here().phones = [];
  here().removals.push({ room: "pi-room", device: "there", at: Date.now() - 1_000 });
  engines.pi.phones = [{ ...phone("there"), age: 1_500 }];
  looks = new PhoneMachines(async (id, method, params) => {
    const answer = await ask(id, method, params);
    if (id === pi.id && method === "phones.get") {
      await new Promise(resolve => setTimeout(resolve, 2_000));
    }
    return answer as never;
  });
  await round();
  expect(ids(pi.id)).toEqual([]);
  expect(here().removals).toEqual([]);
});

it("goes by how long ago each happened, not by the other computer's clock", async () => {
  here().phones = [{ ...phone("removed-later"), age: 120_000 }, { ...phone("back"), age: 30_000 }];
  // Its clock is an hour behind for the first, and ahead for the second.
  engines.pi.removals = [
    { room: "mac-room", device: "removed-later", at: Date.now() - 3_600_000, age: 60_000 },
    { room: "mac-room", device: "back", at: Date.now() + 3_600_000, age: 60_000 },
  ] as HostPhones["removals"] & {};
  await round();
  expect(ids(mac.id)).toEqual(["back"]);
  expect(engines.pi.removals).toEqual([]);
});

it("says how long ago a phone was removed, so it isn't removed again where it is back", async () => {
  here().phones = [];
  here().removals.push({ room: "pi-room", device: "there", at: Date.now() - 60_000, age: 60_000 } as HostPhoneClue);
  engines.pi.phones = [phone("there")];
  let age = 0;
  looks = new PhoneMachines(async (id, method, params) => {
    if (method === "phones.remove") age = (params as { age: number }).age;
    return ask(id, method, params);
  });
  await round();
  expect(ids(pi.id)).toEqual([]);
  expect(age).toBe(60_000);
});

it("doesn't let a computer that is asleep hold up a removal elsewhere", async () => {
  here().phones = [];
  here().removals.push({ room: "pi-room", device: "there" });
  engines.pi.phones = [phone("there")];
  engines.cloud = engine("cloud-room", [], { removals: [{ room: "mac-room", device: "late" }] });
  looks = new PhoneMachines(async (id, method, params) => {
    if (id === cloud.id) await new Promise(resolve => setTimeout(resolve, 30_000));
    return ask(id, method, params);
  });
  const machines = [mac, pi, cloud];
  here().removals.push({ room: "cloud-room", device: "also" });
  engines.cloud.phones = [phone("also")];
  let over = false;
  void looks.round(machines, () => true).then(() => {
    over = true;
  });
  await vi.advanceTimersByTimeAsync(4_000);
  expect(ids(pi.id)).toEqual([]);
  expect(over).toBe(true);
  // What it says in the end still counts.
  here().phones = [phone("late")];
  await vi.advanceTimersByTimeAsync(100_000);
  void looks.round(machines, () => false);
  await vi.advanceTimersByTimeAsync(200_000);
  expect(ids(mac.id)).toEqual([]);
  expect(ids(cloud.id)).toEqual([]);
});

it("leaves a server alone whose removal is for no computer in the list", async () => {
  here().phones = [];
  engines.pi.removals = [{ room: "gone-room", device: "x" }];
  const machines = [mac, pi, cloud];
  await round(machines);
  expect(await round(machines)).toBe(false);
  expect(calls).toEqual(["local-engine phones.get"]);
});

it("changes what a phone may do on the other computers, also where it is only on its way", async () => {
  const change = async (allow: HostPhoneRight[], others = [pi, cloud]) => await allowOnOthers(ask, others, iphone(), allow);
  expect(await change(["chat", "full"])).toEqual([]);
  expect(calls).toEqual([]);

  // A code that waits is stopped, so the phone gets one with its new rights.
  await round();
  expect(iphone().unsure).toHaveLength(1);
  iphone().rights = ["chat", "files"];
  expect(await change(["chat", "files"])).toEqual([]);
  expect(codes.pi).toEqual([]);
  expect(iphone().unsure).toEqual([]);
  await vi.advanceTimersByTimeAsync(3_600_000);
  await round();
  expect(offers).toHaveLength(2);

  // It used that one, and nobody has looked yet.
  join("pi", "on-pi", null);
  expect(await change(["full"])).toEqual([]);
  expect(engines.pi.phones).toMatchObject([{ id: "on-pi", rights: ["full"] }]);

  // One that is off is named, as long as the phone may be on it.
  down.add("cloud");
  expect(await change(["chat"])).toEqual([]);
  iphone().machines = [{ room: "cloud-room", device: "x" }];
  expect(await change(["chat"])).toEqual(["cloud"]);
  expect(engines.pi.phones).toMatchObject([{ id: "on-pi", rights: ["chat"] }]);
  down = new Set();
  engines.cloud = engine("cloud-room", [phone("x")]);
  expect(await allowOnOthers(async (id, method, params) => {
    if (method === "phones.allow") throw new Error("Broken");
    return await ask(id, method, params);
  }, [cloud, pi], iphone(), ["full"])).toEqual(expect.arrayContaining(["cloud"]));
});

it("never passes on that a phone may see the client projects here", async () => {
  iphone().rights = ["chat", "clients"];
  const allowed: unknown[] = [];
  await new PhoneMachines(async (id, method, params) => {
    if (method === "phones.code" || method === "phones.offer") allowed.push((params as { allow: unknown }).allow);
    return await ask(id, method, params);
  }).round([mac, pi], () => true);
  expect(allowed).toEqual([["chat"], ["chat"]]);
});

it("asks nobody when there is no other computer", async () => {
  expect(await round([mac])).toBe(false);
  expect(calls).toEqual([]);
});

it("only asks what the app lets a window ask", () => {
  const allowed = readFileSync("src-tauri/src/remote.rs", "utf8").match(/fn supported_remote_method[\s\S]*?\n}/)![0];
  const files = readdirSync("src/features/phones", { recursive: true, encoding: "utf8" })
    .filter(file => /(?<!\.test)\.tsx?$/.test(file));
  const used = files.flatMap(file =>
    readFileSync(`src/features/phones/${file}`, "utf8").match(/"(phones|projects|environment)\.\w+"/g) ?? []);
  expect(used).toContain('"phones.checked"');
  expect(used.filter(method => !allowed.includes(method))).toEqual([]);
});

import type {
  HostDescriptor, HostPhoneClue, HostPhoneCode, HostPhoneRemoval, HostPhoneRight, HostPhones, HostPhoneUse,
  RemoteMachine,
} from "../../connections/model/protocol";
import { LOCAL_ENGINE_MACHINE_ID } from "../../connections/model/localEngine";
import { onOldEngine } from "../../connections/model/protocol";
import { codeShown, inTurn } from "./codeTurns";

type Ask = <T>(machineId: string, method: string, params: object) => Promise<T>;
type Phone = HostPhones["phones"][number];
type Seen = { room: string; at: number };

/** A computer that can't take phones now is left alone this long. */
const REST = 2 * 60_000;
/** An engine set up again has another room, so it is asked again after this. */
const FRESH = 10 * 60_000;
/** A phone that doesn't use its code gets the next one later and later. */
const LONGEST = 60 * 60_000;
const TRIES = 10;

/**
 * One scan is enough for all of the person's computers. This one asks each of the others for a code of its own and passes
 * it on to the phone, sealed, which then connects by itself. A phone removed here is removed there too.
 *
 * What was passed on is kept by this computer's engine, so it is not forgotten when the window closes. Who used it is
 * asked of the other computer, not of the phone: a phone that doesn't say so can't stay behind there.
 */
export class PhoneMachines {
  private readonly rooms = new Map<string, Seen>();
  private readonly resting = new Map<string, number>();
  private readonly tried = new Map<string, { until: number; times: number }>();
  private woken = 0;

  constructor(private readonly ask: Ask, private readonly pause = 1_000) {}

  /** Answers whether this computer has phones to look after. */
  async round(machines: readonly RemoteMachine[], share: () => boolean): Promise<boolean> {
    const others = machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID && !onOldEngine(machine));
    if (!others.length) return false;
    const { woken } = this;
    const here = await this.here();
    await Promise.all(others.map(async machine => {
      const able = await this.visit(machine.id, here, share).catch(reason => {
        console.warn("[phones] Could not connect phones to", machine.name, reason);
        return false;
      });
      // Unless the person changed something while it was asked.
      if (!able && this.woken === woken) this.resting.set(machine.id, Date.now() + REST);
    }));
    // A phone that has to leave a computer that isn't in the list any more is no reason to look all the time.
    return here.phones.length > 0 || !!here.removals?.some(({ room }) =>
      others.some(({ id }) => (this.room(id) ?? room) === room));
  }

  /** The person changed something, so look at every computer again now. */
  wake() {
    this.woken++;
    this.resting.clear();
  }

  private here() {
    return this.ask<HostPhones>(LOCAL_ENGINE_MACHINE_ID, "phones.get", {});
  }

  private room(id: string) {
    const seen = this.rooms.get(id);
    return seen && Date.now() - seen.at < FRESH ? seen.room : undefined;
  }

  /** False when the computer can't take phones now. */
  private async visit(id: string, here: HostPhones, share: () => boolean): Promise<boolean> {
    if (Date.now() < (this.resting.get(id) ?? 0)) return true;
    const sharing = () => share() && here.state !== "off" && !!here.relay;
    const room = this.room(id);
    const at = (clue: HostPhoneClue) => !room || clue.room === room;
    const waits = sharing() && here.phones.some(phone => this.lacks(id, phone, room)) &&
      !(room && here.phones.some(phone => waiting(phone, room)));
    const follows = here.removals?.some(at) ||
      here.phones.some(phone => phone.unsure?.some(clue => at(clue) && due(phone, clue, sharing())));
    if (!waits && !follows) return true;

    const { capabilities } = await this.ask<HostDescriptor>(id, "environment.describe", {});
    if (!capabilities?.includes("phones")) return false;
    let there = await this.ask<HostPhones>(id, "phones.get", {});
    if (there.room) {
      this.rooms.set(id, { room: there.room, at: Date.now() });
      there = await this.follow(id, there.room, there, here, sharing());
    }
    if (!waits) return !!there.room;

    // Only one that was never set up: switched off is the person's choice, and a join key is never sent around.
    if (there.state === "off" && !there.relay && !here.join && sharing()) {
      there = await this.ask<HostPhones>(id, "phones.setup", { relay: here.relay, off: false });
    }
    for (let i = 0; there.state === "connecting" && i < TRIES; i++) {
      await new Promise(resolve => setTimeout(resolve, this.pause));
      there = await this.ask<HostPhones>(id, "phones.get", {});
    }
    // One without a room is too old to be told apart from the others.
    if (there.state !== "connected" || !there.room) return false;
    this.rooms.set(id, { room: there.room, at: Date.now() });
    await inTurn(id, () => this.pass(id, there.room!, share));
    return true;
  }

  /** Finds out which phones there belong to the ones here, and removes those that were removed here. */
  private async follow(id: string, room: string, there: HostPhones, here: HostPhones, sharing: boolean) {
    const isThere = (device: string) => there.phones.some(phone => phone.id === device);
    // Also stops the code, if it still waits.
    const usedBy = async (secret: string) => {
      const device = (await this.ask<HostPhoneUse>(id, "phones.cancel", { secret }))?.id;
      // Asked again: it may have joined with its code just now.
      if (device && !isThere(device)) there = await this.ask<HostPhones>(id, "phones.get", {});
      return device;
    };
    for (const phone of here.phones) {
      const clues = phone.unsure?.filter(clue => clue.room === room) ?? [];
      const checked = (clue: HostPhoneClue, device?: string, guess?: true) =>
        this.ask(LOCAL_ENGINE_MACHINE_ID, "phones.checked", { id: phone.id, clue, device, guess });
      let on = lives(phone, room);
      for (const clue of clues) {
        if ("code" in clue) continue;
        const real = isThere(clue.device);
        on ||= real;
        await checked(clue, real ? clue.device : undefined);
      }
      for (const clue of clues) {
        // A code that still counts is left alone, unless the phone needs it no more.
        if ("code" in clue && (on || !sharing || clue.until <= Date.now())) {
          const device = await usedBy(clue.code);
          // It may have stopped halfway and not know, so it gets another code. One that left there again doesn't.
          await checked(clue, device, device && isThere(device) ? true : undefined);
        }
      }
    }
    for (const clue of here.removals ?? []) {
      if (clue.room !== room) continue;
      const device = "code" in clue ? await usedBy(clue.code) : clue.device;
      if (device && isThere(device) && !cameBack(there, clue)) {
        there = await this.ask<HostPhones>(id, "phones.remove", { id: device });
      }
      await this.ask(LOCAL_ENGINE_MACHINE_ID, "phones.removed", { clue });
    }
    return there;
  }

  private lacks(id: string, phone: Phone, room: string | undefined) {
    const key = `${id}\0${phone.id}`;
    if (!phone.online) {
      this.tried.delete(key);
      return false;
    }
    return !(room && lives(phone, room)) && Date.now() >= (this.tried.get(key)?.until ?? 0);
  }

  private async pass(id: string, room: string, share: () => boolean) {
    // A new code would stop the one the person is about to scan.
    if (await codeShown(id)) return;
    const { phones, state } = await this.here();
    // Asked at the last moment: the person may have switched it off since. And a new code would stop one that waits.
    if (!share() || state === "off" || phones.some(phone => waiting(phone, room))) return;
    const times = (phone: Phone) => this.tried.get(`${id}\0${phone.id}`)?.times ?? 0;
    const [phone] = phones.filter(item => this.lacks(id, item, room)).sort((a, b) => times(a) - times(b));
    if (!phone) return;
    const allow = passedOn(phone.rights);
    const code = await this.ask<HostPhoneCode>(id, "phones.code", { allow });
    try {
      await this.ask(LOCAL_ENGINE_MACHINE_ID, "phones.offer",
        { id: phone.id, link: code.link, lasts: code.lasts, allow });
    } catch (reason) {
      await this.ask(id, "phones.cancel", { secret: code.secret });
      throw reason;
    }
    const tries = times(phone) + 1;
    const until = Date.now() + Math.min(LONGEST, code.lasts * 2 ** (tries - 1));
    this.tried.set(`${id}\0${phone.id}`, { times: tries, until });
  }
}

/**
 * What a phone may do goes with the phone, so it changes on the person's other computers too, except whether it sees the
 * client projects there. A code it was given there still has the old rights, so that one is stopped. Answers the names of those where it couldn't be changed.
 */
export async function allowOnOthers(
  ask: Ask, others: readonly RemoteMachine[], phone: Phone, allow: readonly HostPhoneRight[],
): Promise<string[]> {
  const clues = [...phone.machines ?? [], ...phone.unsure ?? []];
  if (!clues.length) return [];
  const heard = new Set<string>();
  const silent: string[] = [];
  const failed: string[] = [];
  await Promise.all(others.map(async ({ id, name }) => {
    let there: HostPhones;
    try {
      there = await ask<HostPhones>(id, "phones.get", {});
    } catch (reason) {
      console.warn("[phones] No answer from", name, reason);
      silent.push(name);
      return;
    }
    const { room } = there;
    if (!room) return;
    heard.add(room);
    try {
      const devices = new Set<string>();
      for (const clue of clues.filter(clue => clue.room === room)) {
        if (!("code" in clue)) {
          devices.add(clue.device);
          continue;
        }
        const use = await ask<HostPhoneUse>(id, "phones.cancel", { secret: clue.code });
        // It may have joined with its code just now.
        there = await ask<HostPhones>(id, "phones.get", {});
        if (use) devices.add(use.id);
        else await ask(LOCAL_ENGINE_MACHINE_ID, "phones.checked", { id: phone.id, clue });
      }
      for (const device of devices) {
        const known = there.phones.find(other => other.id === device);
        if (!known) continue;
        const sees = known.rights.filter(right => right === "clients");
        await ask(id, "phones.allow", { id: device, allow: [...passedOn(allow), ...sees] });
      }
    } catch (reason) {
      console.warn("[phones] Could not change the phone on", name, reason);
      failed.push(name);
    }
  }));
  // Which of these it is on, only they could say.
  return clues.some(({ room }) => !heard.has(room)) ? [...failed, ...silent] : failed;
}

/** Joined there by hand after it was removed here, so the person wants it there. A code passed on from here doesn't
 * count: that one has to go. */
function cameBack(there: HostPhones, clue: HostPhoneRemoval) {
  if ("code" in clue || clue.at === undefined) return false;
  const age = there.phones.find(phone => phone.id === clue.device)?.age;
  return age !== undefined && age >= 0 && age < Date.now() - clue.at;
}

/** Client projects are shown per computer, so that is never passed on. An older engine doesn't know the word either. */
const passedOn = (rights: readonly HostPhoneRight[]) => rights.filter(right => right !== "clients");

const lives = (phone: Phone, room: string) => !!phone.machines?.some(place => place.room === room && !place.guess);

/** It can still use the code of that computer it was given. One that left gets another when it is back. */
const waiting = (phone: Phone, room: string) =>
  phone.online && !!phone.unsure?.some(clue => "code" in clue && clue.room === room && clue.until > Date.now());

/** Whether there is something to find out about this now. */
function due(phone: Phone, clue: HostPhoneClue, sharing: boolean) {
  return !("code" in clue) || !sharing || clue.until <= Date.now() || lives(phone, clue.room);
}

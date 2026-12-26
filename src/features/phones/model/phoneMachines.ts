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
type Snapshot = HostPhones & { sent: number; got: number };
/** `at`: when the person removed it, on this computer's clock. */
type Removal = { from: string; clue: HostPhoneRemoval; at?: number };

/** A computer that can't take phones now is left alone this long. */
const REST = 2 * 60_000;
/** An engine set up again has another room, so it is asked again after this. */
const FRESH = 10 * 60_000;
/** A phone that doesn't use its code gets the next one later and later. */
const LONGEST = 60 * 60_000;
const TRIES = 10;
/** One that is asleep can take half a minute to not answer. The others don't wait for it. */
const PATIENCE = 3_000;

/**
 * One scan is enough for all of the person's computers. This one asks each of the others for a code of its own and passes
 * it on to the phone, sealed, which then connects by itself. A phone removed here is removed there too.
 *
 * What was passed on is kept by this computer's engine, so it is not forgotten when the window closes. Who used it is
 * asked of the other computer, not of the phone: a phone that doesn't say so can't stay behind there.
 */
export class PhoneMachines {
  /** An empty room: it answered, and has none. */
  private readonly rooms = new Map<string, Seen>();
  /** Missing rooms need a fresh look. An empty list means there is nothing to do. */
  private readonly queues = new Map<string, { rooms?: string[] }>();
  private readonly asking = new Set<string>();
  /** Removals from an answer that came too late for its round. */
  private readonly late = new Map<string, Removal[]>();
  private readonly resting = new Map<string, number>();
  private readonly tried = new Map<string, { until: number; times: number }>();
  private woken = 0;

  constructor(private readonly ask: Ask, private readonly pause = 1_000) {}

  /** Answers whether this computer has phones to look after. */
  async round(machines: readonly RemoteMachine[], share: () => boolean): Promise<boolean> {
    const others = machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID && !onOldEngine(machine));
    if (!others.length) return false;
    const { woken } = this;
    let here = await this.here();
    const reachable = (from: string, room: string) =>
      (from !== LOCAL_ENGINE_MACHINE_ID && here.room === room) ||
      others.some(({ id }) => id !== from && (this.room(id) ?? room) === room);
    const seen = new Map<string, Snapshot>();
    const removals: Removal[] = [];
    let late = false;
    // A server may have no window of its own. Read it once, then only while it has work or after a removal.
    const looks = Promise.all(others.map(async ({ id, name }) => {
      const waited = this.late.get(id);
      if (waited) {
        this.late.delete(id);
        removals.push(...waited);
        return;
      }
      if (this.asking.has(id) || Date.now() < (this.resting.get(id) ?? 0)) return;
      const queue = this.queues.get(id)?.rooms;
      if (queue && !queue.some(room => reachable(id, room))) return;
      this.asking.add(id);
      const there = await this.inspect(id).catch(reason => {
        console.warn("[phones] Could not check removals on", name, reason);
      }).finally(() => this.asking.delete(id));
      if (!there) {
        if (this.woken === woken) this.resting.set(id, Date.now() + REST);
        return;
      }
      if (late) {
        this.late.set(id, removalsOf(id, there));
        return;
      }
      seen.set(id, there);
      removals.push(...removalsOf(id, there));
    }));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([looks, new Promise(resolve => {
      timer = setTimeout(resolve, PATIENCE);
    })]);
    clearTimeout(timer);
    late = true;
    // A target may have answered before the server queued its removal.
    if (here.room && removals.some(({ clue }) => clue.room === here.room)) {
      try {
        here = await this.here();
        if (here.room) here = await this.follow(LOCAL_ENGINE_MACHINE_ID, here.room, here, [], false, removals);
      } catch (reason) {
        console.warn("[phones] Could not remove a phone here", reason);
        // Continue removals elsewhere without offering this phone another code.
        here = { ...here, phones: [] };
      }
    }
    if (removals.length) seen.clear();
    removals.push(...removalsOf(LOCAL_ENGINE_MACHINE_ID, here));
    await Promise.all(others.map(async machine => {
      const able = await this.visit(machine.id, here, share, removals, seen.get(machine.id)).catch(reason => {
        console.warn("[phones] Could not connect phones to", machine.name, reason);
        return false;
      });
      // Unless the person changed something while it was asked.
      if (!able && this.woken === woken) this.resting.set(machine.id, Date.now() + REST);
    }));
    // A phone that has to leave a computer that isn't in the list any more is no reason to look all the time.
    return here.phones.length > 0 || removals.some(({ from, clue }) => reachable(from, clue.room));
  }

  /** A change can make a computer available or give it new removals. */
  wake(removedFrom?: string) {
    this.woken++;
    this.resting.clear();
    for (const [id, { room }] of this.rooms) {
      if (!room) this.rooms.delete(id);
    }
    if (removedFrom) this.queues.set(removedFrom, {});
  }

  private here() {
    return this.snapshot(LOCAL_ENGINE_MACHINE_ID);
  }

  private async snapshot(id: string, method = "phones.get", params = {}): Promise<Snapshot> {
    const before = this.queues.get(id);
    // The reply's age cannot include the time it took to reach us.
    const sent = Date.now();
    const list = await this.ask<HostPhones>(id, method, params);
    if (id !== LOCAL_ENGINE_MACHINE_ID) {
      // Each reply gets a new object, even when overlapping changes mean we have to ask again.
      const rooms = this.queues.get(id) === before ? list.removals?.map(clue => clue.room) ?? [] : undefined;
      this.queues.set(id, { rooms });
    }
    return { ...list, sent, got: Date.now() };
  }

  private async inspect(id: string) {
    const before = this.queues.get(id);
    const { capabilities } = await this.ask<HostDescriptor>(id, "environment.describe", {});
    if (!capabilities?.includes("phones")) {
      this.rooms.set(id, { room: "", at: Date.now() });
      if (this.queues.get(id) === before) this.queues.set(id, { rooms: [] });
      return;
    }
    const there = await this.snapshot(id);
    this.rooms.set(id, { room: there.room ?? "", at: Date.now() });
    return there;
  }

  private room(id: string) {
    const seen = this.rooms.get(id);
    return seen && Date.now() - seen.at < FRESH ? seen.room : undefined;
  }

  /** False when the computer can't take phones now. */
  private async visit(
    id: string, here: HostPhones, share: () => boolean, removals: Removal[], seen?: Snapshot,
  ): Promise<boolean> {
    // One that still has to answer gets its turn in the next round, so this one can end.
    if (this.asking.has(id) || Date.now() < (this.resting.get(id) ?? 0)) return true;
    const sharing = () => share() && here.state !== "off" && !!here.relay;
    const room = this.room(id);
    const at = (clue: HostPhoneClue) => room === undefined || clue.room === room;
    const waits = sharing() && here.phones.some(phone => this.lacks(id, phone, room)) &&
      !(room && here.phones.some(phone => waiting(phone, room)));
    const follows = removals.some(({ from, clue }) => from !== id && at(clue)) ||
      here.phones.some(phone => phone.unsure?.some(clue => at(clue) && due(phone, clue, sharing())));
    if (!waits && !follows) return true;

    let there = seen ?? await this.inspect(id);
    if (!there) return false;
    if (there.room) {
      there = await this.follow(id, there.room, there, here.phones, sharing(), removals);
    }
    if (!waits) return !!there.room;

    // Only one that was never set up: switched off is the person's choice, and a join key is never sent around.
    if (there.state === "off" && !there.relay && !here.join && sharing()) {
      there = await this.snapshot(id, "phones.setup", { relay: here.relay, off: false });
    }
    for (let i = 0; there.state === "connecting" && i < TRIES; i++) {
      await new Promise(resolve => setTimeout(resolve, this.pause));
      there = await this.snapshot(id);
    }
    // One without a room is too old to be told apart from the others.
    if (there.state !== "connected" || !there.room) return false;
    this.rooms.set(id, { room: there.room, at: Date.now() });
    await inTurn(id, () => this.pass(id, there.room!, share));
    return true;
  }

  /** Checks local clues and handles removals addressed to this room. */
  private async follow(
    id: string, room: string, there: Snapshot, phones: Phone[], sharing: boolean, removals: Removal[],
  ) {
    const isThere = (device: string) => there.phones.some(phone => phone.id === device);
    // Also stops the code, if it still waits.
    const usedBy = async (secret: string) => {
      const device = (await this.ask<HostPhoneUse>(id, "phones.cancel", { secret }))?.id;
      // Asked again: it may have joined with its code just now.
      if (device && !isThere(device)) there = await this.snapshot(id);
      return device;
    };
    for (const phone of phones) {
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
    for (const { from, clue, at } of removals) {
      if (from === id || clue.room !== room) continue;
      const device = "code" in clue ? await usedBy(clue.code) : clue.device;
      if (device && isThere(device) && !cameBack(there, device, clue, at)) {
        try {
          // It may note other places to go from there. The phone may be back in one of them since the person removed it.
          const age = at === undefined ? undefined : Math.max(0, Date.now() - at);
          there = await this.snapshot(id, "phones.remove", { id: device, age });
        } catch (reason) {
          // Another window may have removed it first.
          this.queues.set(id, {});
          there = await this.snapshot(id);
          if (isThere(device)) throw reason;
        }
      }
      await this.snapshot(from, "phones.removed", { clue }).catch(reason => {
        console.warn("[phones] Could not confirm removal on", from, reason);
      });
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
        if (there.phones.some(other => other.id === device)) await ask(id, "phones.allow", { id: device, allow });
      }
    } catch (reason) {
      console.warn("[phones] Could not change the phone on", name, reason);
      failed.push(name);
    }
  }));
  // Which of these it is on, only they could say.
  return clues.some(({ room }) => !heard.has(room)) ? [...failed, ...silent] : failed;
}

/** Joined there by hand after it was removed here, so the person wants it there. */
function cameBack(there: Snapshot, device: string, clue: HostPhoneRemoval, at: number | undefined) {
  if (at === undefined) return false;
  // A code passed on from here could still be used until it ran out, and that phone has to go. Both times are from one clock.
  const left = "code" in clue && clue.at !== undefined ? Math.max(0, clue.until - clue.at) : 0;
  const age = there.phones.find(phone => phone.id === device)?.age;
  return age !== undefined && age >= 0 && age < there.sent - at - left;
}

/** If in doubt the phone goes, so each counts from the latest moment it can have been. */
function removalsOf(from: string, list: Snapshot): Removal[] {
  return list.removals?.map(clue => {
    const { age } = clue;
    // Its clock was set back since, so nothing is known.
    if (age !== undefined && age < 0) return { from, clue };
    return { from, clue, at: age === undefined ? clue.at : list.got - age };
  }) ?? [];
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

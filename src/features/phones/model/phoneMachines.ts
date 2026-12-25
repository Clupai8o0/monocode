import type {
  HostDescriptor, HostPhoneCode, HostPhones, HostPhoneUse, RemoteMachine,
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
 */
export class PhoneMachines {
  private readonly rooms = new Map<string, Seen>();
  private readonly resting = new Map<string, number>();
  /** The phone a computer's newest code is for. */
  private readonly open = new Map<string, { phone: string; secret: string; until: number }>();
  private readonly tried = new Map<string, { until: number; times: number }>();

  constructor(private readonly ask: Ask, private readonly pause = 1_000) {}

  /** Answers whether this computer has phones to look after. */
  async round(machines: readonly RemoteMachine[], share: boolean): Promise<boolean> {
    const others = machines.filter(machine => machine.id !== LOCAL_ENGINE_MACHINE_ID && !onOldEngine(machine));
    if (!others.length) return false;
    const here = await this.ask<HostPhones>(LOCAL_ENGINE_MACHINE_ID, "phones.get", {});
    await Promise.all(others.map(machine => this.visit(machine, here, share).catch(reason => {
      console.warn("[phones] Could not connect phones to", machine.name, reason);
      this.rest(machine.id);
    })));
    return here.phones.length > 0 || !!here.removals?.length;
  }

  /** The person changed something, so look at every computer again now. */
  wake() {
    this.resting.clear();
  }

  private rest(id: string) {
    this.resting.set(id, Date.now() + REST);
  }

  private async visit({ id }: RemoteMachine, here: HostPhones, share: boolean) {
    const sharing = share && here.state !== "off" && !!here.relay;
    const seen = this.rooms.get(id);
    const room = seen && Date.now() - seen.at < FRESH ? seen.room : undefined;
    const waits = sharing && here.phones.some(phone => this.lacks(id, phone, room));
    const leaves = here.removals?.some(place => !room || place.room === room);
    const open = this.open.get(id);
    const left = open && !here.phones.some(phone => phone.id === open.phone) ? open : undefined;
    if (!waits && !leaves && !left || Date.now() < (this.resting.get(id) ?? 0)) return;

    const { capabilities } = await this.ask<HostDescriptor>(id, "environment.describe", {});
    if (!capabilities?.includes("phones")) return this.rest(id);
    // Removed before it said that it used its code, so it may be on that computer already.
    const use = left && await this.ask<HostPhoneUse>(id, "phones.cancel", { secret: left.secret });
    let there = await this.ask<HostPhones>(id, "phones.get", {});
    const remove = async (device: string) => {
      if (there.phones.some(phone => phone.id === device)) {
        there = await this.ask<HostPhones>(id, "phones.remove", { id: device });
      }
    };
    if (use) await remove(use.id);
    if (left) this.open.delete(id);
    for (const place of here.removals ?? []) {
      if (place.room !== there.room) continue;
      await remove(place.device);
      await this.ask(LOCAL_ENGINE_MACHINE_ID, "phones.removed", place);
    }
    if (!waits) {
      if (there.room) this.rooms.set(id, { room: there.room, at: Date.now() });
      else this.rest(id);
      return;
    }

    // Only one that was never set up: switched off is the person's choice.
    if (there.state === "off" && !there.relay) {
      there = await this.ask<HostPhones>(id, "phones.setup", { relay: here.relay, off: false });
    }
    for (let i = 0; there.state === "connecting" && i < TRIES; i++) {
      await new Promise(resolve => setTimeout(resolve, this.pause));
      there = await this.ask<HostPhones>(id, "phones.get", {});
    }
    // One without a room is too old to be told apart from the others.
    if (there.state !== "connected" || !there.room) return this.rest(id);
    this.rooms.set(id, { room: there.room, at: Date.now() });
    await inTurn(id, () => this.pass(id, there.room!, here.phones));
  }

  private lacks(id: string, phone: Phone, room: string | undefined) {
    const key = `${id}\0${phone.id}`;
    if (!phone.online) {
      this.tried.delete(key);
      return false;
    }
    return !(room && phone.machines?.includes(room)) && Date.now() >= (this.tried.get(key)?.until ?? 0);
  }

  private async pass(id: string, room: string, phones: readonly Phone[]) {
    // A new code would stop the one the person is about to scan.
    if (codeShown(id)) return;
    const now = Date.now();
    const open = this.open.get(id);
    if (open && open.until > now &&
      phones.some(phone => phone.id === open.phone && !phone.machines?.includes(room))) return;
    const phone = phones.find(item => this.lacks(id, item, room));
    if (!phone) return;
    const code = await this.ask<HostPhoneCode>(id, "phones.code", { allow: phone.rights });
    try {
      await this.ask(LOCAL_ENGINE_MACHINE_ID, "phones.offer", { id: phone.id, link: code.link, lasts: code.lasts });
    } catch (reason) {
      await this.ask(id, "phones.cancel", { secret: code.secret });
      throw reason;
    }
    const key = `${id}\0${phone.id}`;
    const times = (this.tried.get(key)?.times ?? 0) + 1;
    this.open.set(id, { phone: phone.id, secret: code.secret, until: now + code.lasts });
    this.tried.set(key, { times, until: now + Math.min(LONGEST, code.lasts * 2 ** (times - 1)) });
  }
}

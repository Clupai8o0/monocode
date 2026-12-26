/** Codes of the person's other machines, on their way to a phone that is
 * connected here: the phone then connects to those too, without another scan. */
import type { HostPhoneClue, HostPhonePlace } from "../../src/features/connections/model/protocol";
import { sameClue, type HostStore, type PhonePlaces, type PhoneRight } from "../store";
import { relayAddress } from "./config";

type Offer = { code: string; link: string; until: number };

const KEY = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[0-9a-f-]{36}$/;
const MAX_LINK = 2048;
/** As long as a code works at most. */
const MAX_LASTS = 5 * 60_000;
const MAX_MACHINES = 64;

/** Where a machine's code leads, and what it is there. Throws for anything that isn't one. */
function read(link: unknown): { room: string; code: string } {
  if (typeof link === "string" && link.length <= MAX_LINK && link.startsWith("monocode://connect?")) {
    const query = new URLSearchParams(link.slice(link.indexOf("?")));
    const [room = "", key = "", code = ""] = ["i", "m", "s"].map((name) => query.get(name) ?? "");
    if (query.get("v") === "1" && [room, key, code].every((part) => KEY.test(part))) {
      relayAddress(query.get("r") ?? "");
      return { room, code };
    }
  }
  throw new Error("Invalid code");
}

/**
 * The links are in memory only: a code lasts minutes, and the window can make a new one. That a code was passed on is
 * written down though. Whoever used it has to leave that machine when the phone is removed here, whatever the phone says.
 */
export class PhoneOffers {
  /** Per phone, by room. */
  private readonly offers = new Map<string, Map<string, Offer>>();

  constructor(private readonly store: HostStore) {}

  /** `allow` is what the code lets the phone do there. */
  add(phone: string, link: unknown, lasts: unknown, allow: readonly PhoneRight[]): void {
    const known = this.store.phone({ id: phone });
    if (!known) throw new Error("This phone is already gone");
    // The client projects are shown per machine, so a code never brings those along.
    if (known.rights?.filter((right) => right !== "clients").join() !== allow.join()) throw new Error("This phone may do something else now");
    if (typeof lasts !== "number" || !(lasts > 0 && lasts <= MAX_LASTS)) throw new Error("Invalid time");
    const { room, code } = read(link);
    const until = Date.now() + lasts;
    this.change(phone, (places) => {
      if (places.unsure.length >= MAX_MACHINES) throw new Error("Too many machines");
      return { ...places, unsure: [...places.unsure, { room, code, until }] };
    });
    const own = this.offers.get(phone) ?? new Map<string, Offer>();
    this.offers.set(phone, own.set(room, { code, link: link as string, until }));
  }

  /** The codes this phone can still use. */
  links(phone: string): string[] {
    return [...this.offers.get(phone)?.values() ?? []]
      .flatMap(({ link, until }) => until > Date.now() ? [link] : []);
  }

  /** The phone says where it is connected now. Only machines it was offered count, and only once a window has checked. */
  took(phone: string, places: unknown): void {
    if (!Array.isArray(places) || places.length > MAX_MACHINES) throw new Error("Invalid machines");
    const said = places.map((place: Partial<HostPhonePlace> | null): HostPhonePlace => {
      if (typeof place?.room !== "string" || typeof place.device !== "string" || !DEVICE.test(place.device)) {
        throw new Error("Invalid machines");
      }
      return { room: place.room, device: place.device };
    });
    this.change(phone, ({ machines, unsure }) => {
      for (const place of said) {
        if (![...machines, ...unsure].some(({ room }) => room === place.room)) continue;
        if (machines.some((known) => sameClue(known, place) && !known.guess)) continue;
        // What it says now replaces what it said before. A code stays: that one is not the phone's word.
        unsure = [...unsure.filter((clue) => "code" in clue || clue.room !== place.room), place];
      }
      return { machines, unsure };
    });
  }

  /** A window asked the other machine: the clue led to this device there, or to nothing. */
  checked(phone: string, clue: HostPhoneClue, device?: string, guess = false): void {
    if (device !== undefined && !DEVICE.test(device)) throw new Error("Invalid device");
    // Only now, and not on the phone's word: it may not have heard yet that it was removed there, and then needs the code.
    const own = this.offers.get(phone);
    if ("code" in clue ? own?.get(clue.room)?.code === clue.code : device) own?.delete(clue.room);
    // Removed in the meantime: then the clue is among the removals, and is followed from there.
    if (!this.store.phone({ id: phone })) return;
    this.change(phone, ({ machines, unsure }) => {
      unsure = unsure.filter((other) => !sameClue(other, clue));
      if (device === undefined) return { machines, unsure };
      const place: HostPhonePlace = { room: clue.room, device };
      const known = machines.find((other) => sameClue(other, place));
      if (known && (guess || !known.guess)) return { machines, unsure };
      machines = [...machines.filter((other) => other !== known), guess ? { ...place, guess } : place];
      // It got there another way: what it left behind on the first try is nobody's.
      const sure = machines.some((other) => other.room === place.room && !other.guess);
      const left = sure ? machines.filter((other) => other.room === place.room && other.guess) : [];
      if (left.length) this.store.setPhoneRemovals([...this.store.phoneRemovals(), ...left]);
      return { machines: machines.filter((other) => !left.includes(other)), unsure };
    });
  }

  forget(phone: string): void {
    this.offers.delete(phone);
  }

  private change(phone: string, next: (places: PhonePlaces) => PhonePlaces): void {
    this.store.setPhonePlaces(phone, next(this.store.phonePlaces(phone)));
  }
}

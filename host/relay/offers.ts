/** Codes of the person's other machines, on their way to a phone that is
 * connected here: the phone then connects to those too, without another scan. */
import type { HostPhonePlace } from "../../src/features/connections/model/protocol";
import type { HostStore } from "../store";
import { relayAddress } from "./config";

type Offer = { link: string; until: number };

const KEY = /^[A-Za-z0-9_-]{43}$/;
const DEVICE = /^[0-9a-f-]{36}$/;
const MAX_LINK = 2048;
/** As long as a code works at most. */
const MAX_LASTS = 5 * 60_000;
const MAX_MACHINES = 64;

/** Where a machine's code leads. Throws for anything that isn't one. */
function roomIn(link: unknown): string {
  if (typeof link === "string" && link.length <= MAX_LINK && link.startsWith("monocode://connect?")) {
    const query = new URLSearchParams(link.slice(link.indexOf("?")));
    const room = query.get("i") ?? "";
    if (query.get("v") === "1" && [room, query.get("m"), query.get("s")].every((key) => KEY.test(key ?? ""))) {
      relayAddress(query.get("r") ?? "");
      return room;
    }
  }
  throw new Error("Invalid code");
}

/** In memory only: a code lasts minutes, and the window can make a new one. */
export class PhoneOffers {
  /** Per phone, by room. One that ran out stays: the phone may have used it in the last second. */
  private readonly offers = new Map<string, Map<string, Offer>>();

  constructor(private readonly store: HostStore) {}

  add(phone: string, link: unknown, lasts: unknown): void {
    if (!this.store.phone({ id: phone })) throw new Error("This phone is already gone");
    if (typeof lasts !== "number" || !(lasts > 0 && lasts <= MAX_LASTS)) throw new Error("Invalid time");
    const room = roomIn(link);
    const own = this.offers.get(phone) ?? new Map<string, Offer>();
    if (own.size >= MAX_MACHINES && !own.has(room)) throw new Error("Too many machines");
    own.set(room, { link: link as string, until: Date.now() + lasts });
    this.offers.set(phone, own);
  }

  /** The codes this phone can still use. */
  links(phone: string): string[] {
    return [...this.offers.get(phone)?.values() ?? []]
      .flatMap(({ link, until }) => until > Date.now() ? [link] : []);
  }

  /** The phone says where it is connected now. Only machines it was offered count. */
  took(phone: string, places: unknown): void {
    if (!Array.isArray(places) || places.length > MAX_MACHINES) throw new Error("Invalid machines");
    const own = this.offers.get(phone);
    const taken = places.flatMap((place: Partial<HostPhonePlace> | null) => {
      if (typeof place?.room !== "string" || typeof place.device !== "string" || !DEVICE.test(place.device)) {
        throw new Error("Invalid machines");
      }
      return own?.has(place.room) ? [{ room: place.room, device: place.device }] : [];
    });
    if (!taken.length) return;
    this.store.addPhoneMachines(phone, taken);
    for (const { room } of taken) own!.delete(room);
  }

  forget(phone: string): void {
    this.offers.delete(phone);
  }
}

/** The `phones.*` methods: how a MonoCode window manages the phones of the
 * machine this engine runs on. Never for phones themselves (access.ts). */
import { existsSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { HostPhoneClue, HostPhoneCode, HostPhones, HostPhoneUse } from "../../src/features/connections/model/protocol";
import { clientFolder } from "../access";
import { sameClue, type HostStore } from "../store";
import { parseRights } from "./commands";
import { saveRelayConfig } from "./config";
import type { RelayLink } from "./link";

function describe(store: HostStore, link: RelayLink): HostPhones {
  const { phones: online, ...status } = link.status();
  return {
    ...status,
    phones: store.devices().flatMap(({ id, name, rights, lastSeen, joined }) => {
      if (!rights) return [];
      const { machines, unsure } = store.phonePlaces(id);
      return [{
        id, name, rights: [...rights], online: online.includes(id), ...(lastSeen ? { lastSeen } : {}),
        ...(joined ? { age: Date.now() - joined } : {}),
        ...(machines.length ? { machines } : {}), ...(unsure.length ? { unsure } : {}),
      }];
    }),
    hidden: store.hiddenFolders(),
    ...(existsSync(clientFolder()) ? { clients: true as const } : {}),
    removals: store.phoneRemovals().map((clue) =>
      clue.at === undefined ? clue : { ...clue, age: Date.now() - clue.at }),
  };
}

function text(value: unknown, label: string): string | undefined {
  if (value !== undefined && typeof value !== "string") throw new Error(`Invalid ${label}`);
  return value;
}

function clueIn(value: unknown): HostPhoneClue {
  const { room, device, code } = (value ?? {}) as Record<string, unknown>;
  if (typeof room === "string" && typeof code === "string") return { room, code, until: 0 };
  if (typeof room === "string" && typeof device === "string") return { room, device };
  throw new Error("Invalid place");
}

function hide(store: HostStore, params: Record<string, unknown>): void {
  const folder = resolve(text(params.folder, "folder") || "/");
  const hidden = store.hiddenFolders();
  if (params.hidden === false) {
    store.setHiddenFolders(hidden.filter((path) => path !== folder));
    return;
  }
  // A folder with a typo in it would look hidden and not be.
  try {
    realpathSync(folder);
  } catch {
    throw new Error("Folder not found");
  }
  store.setHiddenFolders([...hidden, folder]);
}

export function answerPhones(
  store: HostStore,
  link: RelayLink | undefined,
  method: string,
  params: Record<string, unknown>,
): HostPhones | HostPhoneCode | HostPhoneUse {
  if (!link) throw new Error("Phones can't connect to this machine");
  switch (method) {
    case "phones.setup": {
      if (params.off !== undefined && typeof params.off !== "boolean") throw new Error("Invalid switch");
      saveRelayConfig(store.directory, {
        relay: text(params.relay, "server address"),
        join: text(params.join, "join key"),
        name: text(params.name, "name"),
        off: params.off,
      });
      link.reload();
      break;
    }
    case "phones.code": {
      if (!Array.isArray(params.allow)) throw new Error("Invalid rights");
      return link.code(parseRights(params.allow.join(",")));
    }
    case "phones.used": {
      const phone = store.phoneCodeUse(String(params.secret));
      if (phone === undefined) throw new Error("This code is no longer valid");
      return phone && { id: phone.id, name: phone.name };
    }
    case "phones.cancel": {
      const phone = store.cancelPhoneCode(String(params.secret));
      return phone && { id: phone.id, name: phone.name };
    }
    case "phones.remove": {
      const id = String(params.id);
      const { age = 0 } = params;
      if (typeof age !== "number" || !Number.isFinite(age) || age < 0) throw new Error("Invalid age");
      if (!store.phone({ id }) || !store.removePhone(id, Date.now() - age)) throw new Error("This phone is already gone");
      link.offers.forget(id);
      break;
    }
    case "phones.allow": {
      const id = String(params.id);
      const { allow, clients } = params;
      if (allow === undefined ? typeof clients !== "boolean" : !Array.isArray(allow)) throw new Error("Invalid rights");
      if (clients !== undefined && typeof clients !== "boolean") throw new Error("Invalid rights");
      const known = store.phone({ id })?.rights;
      if (!known) throw new Error("This phone is already gone");
      // Each only changes itself, so a window with an old list can't switch the client projects on again.
      const rights = allow === undefined ? known : parseRights((allow as unknown[]).join(","));
      const sees = clients ?? known.includes("clients");
      store.setPhoneRights(id, [...rights.filter((right) => right !== "clients"), ...(sees ? ["clients" as const] : [])]);
      if (!sees && known.includes("clients")) link.restart(id);
      break;
    }
    case "phones.offer":
      if (!Array.isArray(params.allow)) throw new Error("Invalid rights");
      link.offers.add(String(params.id), params.link, params.lasts, parseRights(params.allow.join(",")));
      break;
    case "phones.checked":
      link.offers.checked(String(params.id), clueIn(params.clue), text(params.device, "device"),
        params.guess === true);
      break;
    case "phones.removed": {
      const done = clueIn(params.clue);
      store.setPhoneRemovals(store.phoneRemovals().filter((clue) => !sameClue(clue, done)));
      break;
    }
    case "phones.hide":
      hide(store, params);
      break;
  }
  return describe(store, link);
}

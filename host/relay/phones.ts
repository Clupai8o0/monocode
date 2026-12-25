/** The `phones.*` methods: how a MonoCode window manages the phones of the
 * machine this engine runs on. Never for phones themselves (access.ts). */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import type { HostPhoneCode, HostPhones, HostPhoneUse } from "../../src/features/connections/model/protocol";
import type { HostStore } from "../store";
import { parseRights } from "./commands";
import { saveRelayConfig } from "./config";
import type { RelayLink } from "./link";

function describe(store: HostStore, link: RelayLink): HostPhones {
  const { phones: online, ...status } = link.status();
  return {
    ...status,
    phones: store.devices().flatMap(({ id, name, rights, lastSeen }) => {
      if (!rights) return [];
      const machines = store.phoneMachines(id).map(({ room }) => room);
      return [{
        id, name, rights: [...rights], online: online.includes(id),
        ...(lastSeen ? { lastSeen } : {}), ...(machines.length ? { machines } : {}),
      }];
    }),
    hidden: store.hiddenFolders(),
    removals: store.phoneRemovals(),
  };
}

function text(value: unknown, label: string): string | undefined {
  if (value !== undefined && typeof value !== "string") throw new Error(`Invalid ${label}`);
  return value;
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
      if (!store.phone({ id }) || !store.removePhone(id)) throw new Error("This phone is already gone");
      link.offers.forget(id);
      break;
    }
    case "phones.offer":
      link.offers.add(String(params.id), params.link, params.lasts);
      break;
    case "phones.removed":
      store.setPhoneRemovals(store.phoneRemovals()
        .filter(({ room, device }) => room !== params.room || device !== params.device));
      break;
    case "phones.hide":
      hide(store, params);
      break;
  }
  return describe(store, link);
}

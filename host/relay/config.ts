/** Where this machine meets its phones, and the keys it is known by. */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import { keyPairOf, newKeyPair, type KeyPair } from "./noise";

export type RelayConfig = {
  relay: string;
  /** What a private relay asks its machines for. */
  join?: string;
  name: string;
  off?: boolean;
  /** Both made once. A new one would lock out every phone. */
  roomSecret: string;
  privateKey: string;
};

const KEY = /^[A-Za-z0-9_-]{43}$/;

/** Only the address: `https`, or `http` for a relay on this computer. */
export function relayAddress(value: string): string {
  let url: URL;
  try {
    url = new URL(value.includes("://") ? value : `https://${value}`);
  } catch {
    throw new Error("Invalid server address");
  }
  const loopback = ["127.0.0.1", "[::1]", "localhost"].includes(url.hostname);
  if (url.protocol !== "https:" && !(url.protocol === "http:" && loopback)) {
    throw new Error("The server address must start with https://");
  }
  if (url.pathname !== "/" || url.search || url.hash || url.username || url.password) {
    throw new Error("Give the server address without a path, like https://relay.example.com");
  }
  return url.origin;
}

const pathOf = (directory: string) => join(directory, "relay.json");

export function readRelayConfig(directory: string): RelayConfig | undefined {
  if (!existsSync(pathOf(directory))) return undefined;
  const config = JSON.parse(readFileSync(pathOf(directory), "utf8")) as RelayConfig;
  // Making new keys over a damaged file would lock out every phone without a word.
  if (!KEY.test(config?.roomSecret) || !KEY.test(config.privateKey) || typeof config.name !== "string") {
    throw new Error("relay.json in the host's folder is damaged; delete it and connect your phones again");
  }
  return { ...config, relay: relayAddress(config.relay) };
}

/** Changes what is given and keeps the rest, most of all the keys. */
export function saveRelayConfig(
  directory: string,
  change: { relay?: string; join?: string; name?: string; off?: boolean },
): RelayConfig {
  const saved = readRelayConfig(directory);
  const relay = change.relay === undefined ? saved?.relay : relayAddress(change.relay);
  if (!relay) throw new Error("Give the server's address with --relay");
  if (change.join !== undefined && !/^[\x21-\x7e]{0,256}$/.test(change.join)) throw new Error("Invalid join key");
  // A join key belongs to one relay, so it isn't shown to the next one.
  const joinKey = change.join ?? (relay === saved?.relay ? saved.join : undefined);
  const config: RelayConfig = {
    relay,
    ...(joinKey ? { join: joinKey } : {}),
    name: (change.name ?? saved?.name ?? hostname().replace(/\.local$/, "")).trim().slice(0, 64) || "Computer",
    ...(change.off ?? saved?.off ? { off: true } : {}),
    roomSecret: saved?.roomSecret ?? randomBytes(32).toString("base64url"),
    privateKey: saved?.privateKey ?? newKeyPair().privateKey.toString("base64url"),
  };
  const next = `${pathOf(directory)}.${process.pid}.tmp`;
  writeFileSync(next, JSON.stringify(config), { mode: 0o600 });
  renameSync(next, pathOf(directory));
  return config;
}

export function roomOf(roomSecret: string): string {
  return createHash("sha256").update("monocode-relay-room/1\n").update(Buffer.from(roomSecret, "base64url")).digest("base64url");
}

export function keysOf(config: RelayConfig): KeyPair {
  return keyPairOf(Buffer.from(config.privateKey, "base64url"));
}

/** What the QR says (relay/PROTOCOL.md section 2). */
export function codeLink(config: RelayConfig, secret: string): string {
  const query = new URLSearchParams({
    v: "1", r: config.relay, i: roomOf(config.roomSecret), m: keysOf(config).publicKey.toString("base64url"), s: secret,
  });
  // A name with a space reads "+" in this form, which not every phone undoes.
  return `monocode://connect?${query}&n=${encodeURIComponent(config.name)}`;
}

import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it } from "vitest";
import { parseRights } from "./commands";
import { codeLink, keysOf, readRelayConfig, relayAddress, roomOf, saveRelayConfig } from "./config";

let directory: string;
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "monocode-relay-config-"));
});
afterEach(() => rmSync(directory, { recursive: true, force: true }));

it("only takes a relay's address over https, or on this computer", () => {
  expect(relayAddress("relay.example.com")).toBe("https://relay.example.com");
  expect(relayAddress("https://relay.example.com:8443/")).toBe("https://relay.example.com:8443");
  expect(relayAddress("http://127.0.0.1:8788")).toBe("http://127.0.0.1:8788");
  for (const bad of ["http://relay.example.com", "ws://relay.example.com", "https://a.example/path", "https://a.example/?x=1",
    "https://me:pw@a.example", "http://127.0.0.1.example.com", "", "file:///etc"]) {
    expect(() => relayAddress(bad), bad).toThrow();
  }
});

it("makes the keys once and keeps them through every change", () => {
  expect(readRelayConfig(directory)).toBeUndefined();
  expect(() => saveRelayConfig(directory, {})).toThrow("--relay");
  const first = saveRelayConfig(directory, { relay: "a.example", join: "k3y", name: "Mac" });
  expect(statSync(join(directory, "relay.json")).mode & 0o777).toBe(process.platform === "win32" ? 0o666 : 0o600);
  const off = saveRelayConfig(directory, { off: true });
  expect(off).toEqual({ ...first, off: true });
  expect(saveRelayConfig(directory, { off: false })).toEqual(first);
  // The key of one relay is not for the next.
  const moved = saveRelayConfig(directory, { relay: "b.example" });
  expect(moved.join).toBeUndefined();
  expect([moved.roomSecret, moved.privateKey]).toEqual([first.roomSecret, first.privateKey]);
});

it("doesn't replace the keys in a damaged file", () => {
  const file = join(directory, "relay.json");
  for (const text of ["{}", "null", JSON.stringify({ relay: "https://a.example", name: "Mac", roomSecret: "x", privateKey: "y" })]) {
    writeFileSync(file, text);
    expect(() => saveRelayConfig(directory, { relay: "a.example" }), text).toThrow("damaged");
    expect(readFileSync(file, "utf8")).toBe(text);
  }
});

it("puts what a phone needs in the link, and no key of this computer", () => {
  const config = saveRelayConfig(directory, { relay: "a.example", name: "Sam's Mac & more" });
  const link = codeLink(config, "s".repeat(43));
  expect(Object.fromEntries(new URL(link).searchParams)).toEqual({
    v: "1", r: "https://a.example", i: roomOf(config.roomSecret), m: keysOf(config).publicKey.toString("base64url"),
    s: "s".repeat(43), n: "Sam's Mac & more",
  });
  expect(link).not.toContain(config.roomSecret);
  expect(link).not.toContain(config.privateKey);
});

it("reads the rights someone types", () => {
  expect(parseRights("read")).toEqual([]);
  expect(parseRights("read, chat")).toEqual(["chat"]);
  expect(parseRights("edit")).toEqual(["files", "edit"]);
  expect(() => parseRights("chat,terminal")).toThrow('Unknown right "terminal"');
});

import { afterEach, expect, it } from "vitest";
import { HostStore } from "./store";
import { CLI_SETTING_KEYS, readCliSettings, writeCliSetting } from "./cli-settings";
import { REMOTE_PROVIDERS } from "../src/features/connections/model/protocol";
import { RUNTIME_MODES } from "../src/features/sessions/model/session";

const stores: HostStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
});

function setup() {
  const store = new HostStore(":memory:");
  stores.push(store);
  return store;
}

it("returns every unset key, writes metadata and deletes a reset value", () => {
  const store = setup();
  expect(readCliSettings(store)).toEqual(Object.fromEntries(CLI_SETTING_KEYS.map((key) => [key, null])));
  expect(writeCliSetting(store, "sessions.model", "codex:test")).toBe("codex:test");
  expect(readCliSettings(store)["sessions.model"]).toBe("codex:test");
  expect(store.db.prepare("SELECT value FROM metadata WHERE key=?").get("setting:sessions.model")?.value)
    .toBe("codex:test");
  expect(writeCliSetting(store, "sessions.model", null)).toBeNull();
  expect(store.db.prepare("SELECT value FROM metadata WHERE key=?").get("setting:sessions.model"))
    .toBeUndefined();
});

it("accepts the declared harnesses and runtime modes and resets every key", () => {
  const store = setup();
  for (const provider of REMOTE_PROVIDERS) {
    expect(writeCliSetting(store, "sessions.harness", provider)).toBe(provider);
  }
  for (const mode of RUNTIME_MODES) {
    expect(writeCliSetting(store, "sessions.mode", mode)).toBe(mode);
  }
  for (const key of CLI_SETTING_KEYS) {
    expect(writeCliSetting(store, key, null)).toBeNull();
  }
});

it.each([
  ["theme", null, /Unknown setting theme; use one of/],
  ["sessions.harness", "notepad", /Unknown harness/],
  ["sessions.harness", 5, /Unknown harness/],
  ["sessions.mode", "yolo", /Unknown permission mode/],
  ["sessions.mode", false, /Unknown permission mode/],
  ["sessions.model", "", /Invalid model/],
  ["sessions.model", "x".repeat(201), /Invalid model/],
  ["sessions.model", "a\0b", /Invalid model/],
  ["sessions.model", 5, /Invalid model/],
  ["projects.parent", "relative/path", /must be an absolute path/],
  ["projects.parent", 5, /must be an absolute path/],
])("rejects an invalid value for %s", (key, value, message) => {
  expect(() => writeCliSetting(setup(), key as string, value)).toThrow(message as RegExp);
});

it("accepts boundary model lengths and absolute parent paths", () => {
  const store = setup();
  expect(writeCliSetting(store, "sessions.model", "x")).toBe("x");
  expect(writeCliSetting(store, "sessions.model", "x".repeat(200))).toBe("x".repeat(200));
  expect(writeCliSetting(store, "projects.parent", "/code")).toBe("/code");
});

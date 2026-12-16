// @vitest-environment happy-dom
import { Window } from "happy-dom";
import { beforeEach, describe, expect, it } from "vitest";
import {
  __resetRemoteControlStore,
  forgetRemoteControl,
  remoteControlEnded,
  remoteControlState,
  remoteControlWanted,
  setRemoteControlState,
  setRemoteControlWanted,
} from "./remoteControlStore";

Object.defineProperty(globalThis, "localStorage", {
  configurable: true,
  value: new Window().localStorage,
});

const WANTED_KEY = "monocode.fork.remoteControl.sessions";
const REFUSED_KEY = "monocode.fork.remoteControl.offSessions";

beforeEach(() => {
  __resetRemoteControlStore();
  localStorage.clear();
});

describe("the wanted set", () => {
  it("keeps another window's disable when enabling or forgetting a different session", () => {
    setRemoteControlWanted("a", true);
    setRemoteControlWanted("b", true);
    localStorage.setItem(WANTED_KEY, '["b"]');
    localStorage.setItem(REFUSED_KEY, '["a"]');
    setRemoteControlWanted("c", true);
    __resetRemoteControlStore();
    expect(remoteControlWanted("a")).toBe(false);
    expect(remoteControlWanted("c")).toBe(true);

    localStorage.setItem(WANTED_KEY, '["c"]');
    localStorage.setItem(REFUSED_KEY, '["a","b"]');
    forgetRemoteControl("c");
    __resetRemoteControlStore();
    expect(remoteControlWanted("b")).toBe(false);
    expect(remoteControlWanted("c")).toBeUndefined();
  });

  it("persists to localStorage and is re-read after a reset", () => {
    setRemoteControlWanted("session-a", true);
    setRemoteControlWanted("session-b", true);
    expect(JSON.parse(localStorage.getItem(WANTED_KEY) ?? "[]")).toEqual([
      "session-a",
      "session-b",
    ]);

    __resetRemoteControlStore();
    expect(remoteControlWanted("session-a")).toBe(true);
    expect(remoteControlWanted("session-b")).toBe(true);
  });

  it("forgets a session when it is turned off", () => {
    setRemoteControlWanted("session-a", true);
    setRemoteControlWanted("session-a", false);
    expect(JSON.parse(localStorage.getItem(WANTED_KEY) ?? "[]")).toEqual([]);
    expect(JSON.parse(localStorage.getItem(REFUSED_KEY) ?? "[]")).toEqual([
      "session-a",
    ]);
    __resetRemoteControlStore();
    expect(remoteControlWanted("session-a")).toBe(false);
  });
});

describe("remoteControlState", () => {
  it("is waiting when wanted with no live state, and off otherwise", () => {
    expect(remoteControlState("session-a")).toEqual({ status: "off" });
    setRemoteControlWanted("session-a", true);
    expect(remoteControlState("session-a")).toEqual({ status: "waiting" });
    expect(remoteControlState("session-b")).toEqual({ status: "off" });
  });

  it("keeps a live state until it ends, then falls back to waiting", () => {
    setRemoteControlWanted("session-a", true);
    setRemoteControlState("session-a", {
      status: "on",
      url: "https://claude.ai/code/session_x",
    });
    expect(remoteControlState("session-a")).toEqual({
      status: "on",
      url: "https://claude.ai/code/session_x",
    });

    remoteControlEnded("session-a");
    expect(remoteControlState("session-a")).toEqual({ status: "waiting" });
  });

  it("falls back to off when the session was not wanted", () => {
    setRemoteControlState("session-a", { status: "starting" });
    remoteControlEnded("session-a");
    expect(remoteControlState("session-a")).toEqual({ status: "off" });
  });

  it("off clears the live state", () => {
    setRemoteControlState("session-a", {
      status: "failed",
      error: "Claude could not start Remote Control",
    });
    setRemoteControlState("session-a", { status: "off" });
    expect(remoteControlState("session-a")).toEqual({ status: "off" });
  });
});

describe("remoteControlWanted", () => {
  it("remembers on, off and no choice, across a reload", () => {
    expect(remoteControlWanted("session-c")).toBeUndefined();
    setRemoteControlWanted("session-c", false);
    expect(remoteControlWanted("session-c")).toBe(false);
    __resetRemoteControlStore();
    expect(remoteControlWanted("session-c")).toBe(false);
    setRemoteControlWanted("session-c", true);
    expect(remoteControlWanted("session-c")).toBe(true);
    __resetRemoteControlStore();
    expect(remoteControlWanted("session-c")).toBe(true);
  });
});

describe("forgetRemoteControl", () => {
  it("drops the wish, refusal, and live state", () => {
    setRemoteControlWanted("session-a", true);
    setRemoteControlState("session-a", { status: "on", url: "https://x" });
    forgetRemoteControl("session-a");
    expect(remoteControlWanted("session-a")).toBeUndefined();
    expect(remoteControlState("session-a")).toEqual({ status: "off" });
    expect(JSON.parse(localStorage.getItem(WANTED_KEY) ?? "[]")).toEqual([]);
    expect(JSON.parse(localStorage.getItem(REFUSED_KEY) ?? "[]")).toEqual([]);
  });
});

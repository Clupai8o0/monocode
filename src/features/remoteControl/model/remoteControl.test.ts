import { describe, expect, it } from "vitest";
import {
  initializeVerdict,
  remoteControlLink,
  remoteControlSwitch,
} from "./remoteControl";

describe("initializeVerdict", () => {
  it("reads auto and available from an initialize payload", () => {
    expect(
      initializeVerdict({
        remote_control_auto_enable: true,
        remote_control_available: true,
      }),
    ).toEqual({ auto: true, available: true });
    expect(
      initializeVerdict({
        remote_control_auto_enable: false,
        remote_control_available: false,
      }),
    ).toEqual({ auto: false, available: false });
  });

  it("treats a missing available flag as available", () => {
    expect(initializeVerdict({ remote_control_auto_enable: true })).toEqual({
      auto: true,
      available: true,
    });
  });

  it("is undefined when both fields are absent", () => {
    expect(initializeVerdict({ commands: [] })).toBeUndefined();
    expect(initializeVerdict({})).toBeUndefined();
  });
});

describe("remoteControlSwitch", () => {
  it("builds the control request body", () => {
    expect(remoteControlSwitch(true)).toEqual({
      subtype: "remote_control",
      enabled: true,
    });
    expect(remoteControlSwitch(false)).toEqual({
      subtype: "remote_control",
      enabled: false,
    });
  });
});

describe("remoteControlLink", () => {
  it("prefers session_url over connect_url when both are https", () => {
    expect(
      remoteControlLink({
        session_url: "https://claude.ai/code/session_x",
        connect_url: "https://claude.ai/code/connect_y",
      }),
    ).toBe("https://claude.ai/code/session_x");
  });

  it("falls back to connect_url", () => {
    expect(
      remoteControlLink({ connect_url: "https://claude.ai/code/connect_y" }),
    ).toBe("https://claude.ai/code/connect_y");
  });

  it("ignores non-https links", () => {
    expect(
      remoteControlLink({ session_url: "http://claude.ai/code/session_x" }),
    ).toBeUndefined();
    expect(remoteControlLink({ connect_url: "claude.ai/code/connect_y" })).toBe(
      undefined,
    );
  });
});
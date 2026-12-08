import { describe, expect, it } from "vitest";
import { ControlGrants, APP_TURN_INACTIVE } from "./control-grants";

describe("in-memory control grants", () => {
  it("gives stable independent namespace credentials, revokes them, and rotates on restart", () => {
    const grants = new ControlGrants(() => true);
    const first = grants.prepare("lead", true);
    const second = grants.prepare("other", false);
    expect(grants.prepare("lead", true)).toEqual(first);
    expect(first.app).not.toBe(first.control);
    expect(first.app).not.toBe(second.app);
    expect(second.control).toBeUndefined();
    expect(grants.resolve("control", first.control!)).toBe("lead");
    expect(() => grants.resolve("control", second.app)).toThrow("unauthorized");
    grants.revoke("lead");
    expect(() => grants.resolve("app", first.app)).toThrow("unauthorized");
    expect(grants.prepare("lead", true)).not.toEqual(first);
    const restarted = new ControlGrants(() => true);
    expect(() => restarted.resolve("app", second.app)).toThrow("unauthorized");
  });

  it("validates live eligibility for every call, without changing installed child tokens", () => {
    let running = true;
    const grants = new ControlGrants((_id, namespace) => namespace === "control" || running);
    const env = grants.env("lead", "127.0.0.1:123", true);
    expect(grants.resolve("app", env.MONOCODE_APP_TOKEN!)).toBe("lead");
    running = false;
    expect(() => grants.resolve("app", env.MONOCODE_APP_TOKEN!)).toThrow(APP_TURN_INACTIVE);
    expect(grants.env("lead", "127.0.0.1:123", true)).toEqual(env);
    expect(grants.resolve("control", env.MONOCODE_CONTROL_TOKEN!)).toBe("lead");
    grants.clear();
    expect(() => grants.resolve("control", env.MONOCODE_CONTROL_TOKEN!)).toThrow("unauthorized");
  });
});

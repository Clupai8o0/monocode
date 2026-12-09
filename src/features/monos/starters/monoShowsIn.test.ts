// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { addMonoProject, findMono } from "../model/mono";
import { KICKOFF_MONO } from "./kickoffMono";
import { monoShowsIn } from "./monoShowsIn";
import { ensureStarterMono } from "./starterMono";

const none = () => false;

beforeEach(() => {
  const stored = new Map<string, string>();
  vi.stubGlobal("localStorage", {
    getItem: (key: string) => stored.get(key) ?? null,
    setItem: (key: string, value: string) => stored.set(key, value),
    removeItem: (key: string) => stored.delete(key),
    clear: () => stored.clear(),
  });
});

afterEach(() => vi.unstubAllGlobals());

describe("monoShowsIn", () => {
  it("shows a Mono with no project in every project", () => {
    expect(monoShowsIn({ id: "m", projects: [] }, "/a", none)).toBe(true);
  });

  it("shows a Mono with projects only in those", () => {
    expect(monoShowsIn({ id: "m", projects: ["/a"] }, "/a/", none)).toBe(true);
    expect(monoShowsIn({ id: "m", projects: ["/a"] }, "/b", none)).toBe(false);
  });

  it("shows a starter Mono everywhere even after it made a project", () => {
    const starter = (id: string) => id === "kickoff";
    expect(
      monoShowsIn({ id: "kickoff", projects: ["/glow-up"] }, "/monocode", starter),
    ).toBe(true);
    expect(
      monoShowsIn({ id: "other", projects: ["/glow-up"] }, "/monocode", starter),
    ).toBe(false);

    const kickoffId = ensureStarterMono(KICKOFF_MONO)!;
    addMonoProject(kickoffId, "/glow-up");
    expect(monoShowsIn(findMono(kickoffId)!, "/monocode")).toBe(true);
  });
});

import { describe, expect, it } from "vitest";
import {
  canAutosave,
  initialSync,
  keepMineExpected,
  onDiskRead,
  onSaveRefused,
  onSaved,
} from "./fileSync";

const present = (content: string, version: string) => ({ kind: "present" as const, content, version });
const clean = { dirty: false, text: "a" };
const dirty = { dirty: true, text: "mine" };

describe("fileSync", () => {
  it("ignores the watcher re-reading our own save", () => {
    const s = onSaved(initialSync("v1"), "v2");
    const r = onDiskRead(s, present("mine", "v2"), { dirty: false, text: "mine" });
    expect(r.action).toEqual({ type: "none" });
    expect(r.state).toEqual({ baseVersion: "v2", conflict: null });
  });
  it("reloads a clean buffer on another version", () => {
    const r = onDiskRead(initialSync("v1"), present("b", "v2"), clean);
    expect(r.action).toEqual({ type: "reload", content: "b" });
    expect(r.state.baseVersion).toBe("v2");
  });
  it("marks saved when dirty buffer equals disk", () => {
    const r = onDiskRead(initialSync("v1"), present("mine", "v2"), dirty);
    expect(r.action).toEqual({ type: "markSaved" });
    expect(r.state.baseVersion).toBe("v2");
  });
  it("conflicts when dirty and disk differs, keeping base", () => {
    const r = onDiskRead(initialSync("v1"), present("b", "v2"), dirty);
    expect(r.action).toEqual({ type: "conflict" });
    expect(r.state.baseVersion).toBe("v1");
    expect(r.state.conflict).toEqual({ kind: "changed", diskText: "b", diskVersion: "v2" });
    expect(canAutosave(r.state)).toBe(false);
  });
  it("clears the conflict when disk returns to base", () => {
    const c = onDiskRead(initialSync("v1"), present("b", "v2"), dirty).state;
    const r = onDiskRead(c, present("a", "v1"), dirty);
    expect(r.action).toEqual({ type: "none" });
    expect(r.state.conflict).toBeNull();
    expect(canAutosave(r.state)).toBe(true);
  });
  it("deleted conflict, dirty or not", () => {
    for (const b of [clean, dirty]) {
      const r = onDiskRead(initialSync("v1"), { kind: "missing" }, b);
      expect(r.action).toEqual({ type: "conflict" });
      expect(r.state).toEqual({ baseVersion: "v1", conflict: { kind: "deleted" } });
    }
  });
  it("deleted then recreated with other text while dirty becomes changed", () => {
    const d = onDiskRead(initialSync("v1"), { kind: "missing" }, dirty).state;
    const r = onDiskRead(d, present("new", "v3"), dirty);
    expect(r.action).toEqual({ type: "conflict" });
    expect(r.state.conflict).toEqual({ kind: "changed", diskText: "new", diskVersion: "v3" });
  });
  it("deleted then recreated with the base content clears", () => {
    const d = onDiskRead(initialSync("v1"), { kind: "missing" }, dirty).state;
    expect(onDiskRead(d, present("a", "v1"), dirty).state.conflict).toBeNull();
  });
  it("onSaveRefused sets conflict from disk", () => {
    const s = initialSync("v1");
    expect(onSaveRefused(s, { kind: "missing" }).conflict).toEqual({ kind: "deleted" });
    expect(onSaveRefused(s, present("x", "v9")).conflict).toEqual({
      kind: "changed",
      diskText: "x",
      diskVersion: "v9",
    });
  });
  it("onSaved clears conflict", () => {
    const s = onSaveRefused(initialSync("v1"), { kind: "missing" });
    expect(onSaved(s, "v5")).toEqual({ baseVersion: "v5", conflict: null });
  });
  it("keepMineExpected", () => {
    const s = initialSync("v1");
    expect(keepMineExpected(s)).toBe("v1");
    expect(keepMineExpected(onSaveRefused(s, present("x", "v9")))).toBe("v9");
    expect(keepMineExpected(onSaveRefused(s, { kind: "missing" }))).toBe("missing");
  });
});

import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  forgetHtmlPreviewRules,
  HTML_PREVIEW_RULES,
  htmlPreviewRulesEpoch,
  markHtmlPreviewRulesSent,
  needsHtmlPreviewRules,
  noteHtmlPreviewContext,
} from "./htmlPreviewRules";

describe("HTML preview rules", () => {
  it("tells each agent in a chat once, until its context is replaced", () => {
    expect(needsHtmlPreviewRules("s1", "codex", "p1")).toBe(true);
    markHtmlPreviewRulesSent("s1", "codex", "p1", htmlPreviewRulesEpoch("s1"));
    expect(needsHtmlPreviewRules("s1", "codex", "p1")).toBe(false);
    expect(needsHtmlPreviewRules("s1", "codex", undefined)).toBe(true);
    expect(needsHtmlPreviewRules("s1", "grok", "p1")).toBe(true);
    expect(needsHtmlPreviewRules("s10", "codex", "p1")).toBe(true);

    markHtmlPreviewRulesSent(
      "s10",
      "codex",
      "p1",
      htmlPreviewRulesEpoch("s10"),
    );
    forgetHtmlPreviewRules("s1");
    expect(needsHtmlPreviewRules("s1", "codex", "p1")).toBe(true);
    expect(needsHtmlPreviewRules("s10", "codex", "p1")).toBe(false);
  });

  it("tells an agent again once its context was compacted, even mid-turn", () => {
    const send = () => {
      const epoch = htmlPreviewRulesEpoch("c1");
      return () => markHtmlPreviewRulesSent("c1", "codex", "p1", epoch);
    };
    const needs = () => needsHtmlPreviewRules("c1", "codex", "p1");
    const finish = send();
    noteHtmlPreviewContext("c1", 20_000);
    noteHtmlPreviewContext("c1", 5_000);
    noteHtmlPreviewContext("c1", 180_000);
    noteHtmlPreviewContext("c1", 150_000);
    finish();
    expect(needs()).toBe(false);
    noteHtmlPreviewContext("c1", 40_000);
    expect(needs()).toBe(true);

    const compactedMidTurn = send();
    noteHtmlPreviewContext("c1", 12_000);
    compactedMidTurn();
    expect(needs()).toBe(true);
    send()();
    expect(needs()).toBe(false);
  });

  it("sends once after a manual compaction, whatever the context was before", () => {
    noteHtmlPreviewContext("m1", 100_000);
    forgetHtmlPreviewRules("m1");
    const epoch = htmlPreviewRulesEpoch("m1");
    noteHtmlPreviewContext("m1", 20_000);
    markHtmlPreviewRulesSent("m1", "claude", "p1", epoch);
    expect(needsHtmlPreviewRules("m1", "claude", "p1")).toBe(false);
  });

  it("names every file type the preview serves, and its size cap", () => {
    const rust = readFileSync("src-tauri/src/fork_html.rs", "utf8");
    const body = rust.slice(
      rust.indexOf("fn asset_mime"),
      rust.indexOf("fn parse_range"),
    );
    const served = [...body.matchAll(/^\s*("[^=]+") =>/gm)].flatMap((row) =>
      [...row[1].matchAll(/"([a-z0-9]+)"/g)].map((name) => name[1]),
    );
    expect(served.length).toBeGreaterThan(15);
    const list = /Only ([^.]+) load, up to/.exec(HTML_PREVIEW_RULES)?.[1] ?? "";
    const named = new Set(list.split(/, | and /));
    expect(
      served.filter((type) => type !== "jpeg" && !named.has(type)),
    ).toEqual([]);
    expect(rust).toContain("MAX_ASSET_BYTES: u64 = 16 * 1024 * 1024");
    expect(HTML_PREVIEW_RULES).toContain("up to 16 MB");
  });
});

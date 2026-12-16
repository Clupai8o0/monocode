import { describe, expect, it, vi } from "vitest";

vi.mock("@tauri-apps/api/core", () => ({ invoke: vi.fn(async () => null) }));

import { closeStateOfBlocks, parseCloseLine } from "./closeState";

describe("parseCloseLine", () => {
  it("reads the three close lines, with markdown around them", () => {
    expect(
      parseCloseLine("- **Close:** `Safe to close: nothing left to do.`"),
    ).toEqual({
      kind: "safe",
      detail: "",
    });
    expect(
      parseCloseLine(
        "**Close:** Safe to close, handover ready: .claude/handoff.md",
      ),
    ).toEqual({ kind: "handover", detail: ".claude/handoff.md" });
    expect(
      parseCloseLine("- **Close:** `Not safe to close: tests still running.`"),
    ).toEqual({ kind: "unsafe", detail: "tests still running" });
  });

  it("reads a close line that ends the reply on its own", () => {
    expect(
      parseCloseLine("All done.\n\n`Safe to close: nothing left to do.`\n"),
    ).toEqual({
      kind: "safe",
      detail: "",
    });
    expect(
      parseCloseLine("Done.\nNot safe to close: tests running")?.kind,
    ).toBe("unsafe");
    expect(
      parseCloseLine("Done.\nSafe to close, handover ready: h.md")?.kind,
    ).toBe("handover");
  });

  it("strips markdown wrappers without editing underscores in handover paths", () => {
    const path = "/repos/new_app/file_name.md";
    expect(parseCloseLine(`__Close:__ Safe to close, handover ready: \`${path}\``)).toEqual({
      kind: "handover", detail: path,
    });
    expect(parseCloseLine(`_Safe to close, handover ready: ${path}_`)?.detail).toBe(path);
  });

  it("does not take prose for a bare close line", () => {
    expect(
      parseCloseLine("Safe to close: yes.\nThe tests still need a look."),
    ).toBeNull();
    expect(parseCloseLine("Safe to close once the tests pass")).toBeNull();
  });

  it.each(["once the tests pass", "if the build succeeds", ", when CI finishes", ": only after review"])(
    "does not mark a conditional Close line safe (%s)", (condition) => {
      expect(parseCloseLine(`Close: Safe to close ${condition}`)).toBeNull();
    },
  );

  it("uses the last close line and ignores other text", () => {
    const text =
      "Close: Not safe to close: x\nmore\n- Close: Safe to close: done";
    expect(parseCloseLine(text)?.kind).toBe("safe");
    expect(parseCloseLine("No close line here.")).toBeNull();
    expect(parseCloseLine("Close: maybe later")).toBeNull();
  });
});

describe("closeStateOfBlocks", () => {
  const reply = (text: string) => ({ role: "assistant" as const, text });
  const user = (text: string) => ({ role: "user" as const, text });

  it("reads the last reply of the last turn", () => {
    expect(
      closeStateOfBlocks([
        user("go"),
        reply("working"),
        { role: "tool", text: "ls" },
        reply("Recap\n- Close: Safe to close, handover ready: h.md"),
      ]),
    ).toEqual({ kind: "handover", detail: "h.md" });
  });

  it("drops the state once the user writes again", () => {
    expect(
      closeStateOfBlocks([
        reply("Close: Safe to close: done"),
        user("one more thing"),
      ]),
    ).toBeNull();
  });
});

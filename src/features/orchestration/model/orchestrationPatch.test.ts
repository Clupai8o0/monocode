import { describe, expect, it } from "vitest";
import { formatTaskPatch, type PatchFile } from "./orchestrationPatch";

const file = (patch: Partial<PatchFile>): PatchFile => ({
  relative: "src/a.ts",
  status: "modified",
  original: "",
  current: "",
  binary: false,
  tooLarge: false,
  ...patch,
});

describe("formatTaskPatch", () => {
  it("shows removed and added lines with their line numbers", () => {
    const patch = formatTaskPatch([
      file({ original: "one\ntwo\nthree\n", current: "one\n2\nthree\nfour\n" }),
    ]);
    expect(patch).toBe(
      "--- a/src/a.ts\n+++ b/src/a.ts (modified)\n" +
        "@@ -2 +2 @@\n-two\n+2\n" +
        "@@ -4 +4 @@\n+four\n",
    );
  });

  it("names binary and oversized files without their contents", () => {
    const patch = formatTaskPatch([
      file({ relative: "logo.png", status: "added", binary: true, current: "\u0000" }),
      file({ relative: "big.json", tooLarge: true, original: "x", current: "y" }),
    ]);
    expect(patch).toContain("logo.png (added)\nBinary file changed\n");
    expect(patch).toContain("big.json (modified)\nFile too large to show\n");
    expect(patch).not.toContain("\u0000");
  });

  it("marks a missing final newline and a new file", () => {
    const patch = formatTaskPatch([
      file({ relative: "new.txt", status: "added", current: "hi" }),
    ]);
    expect(patch).toContain("@@ -1 +1 @@\n+hi\n\\ No newline at end of file\n");
  });

  it("stops one character past the limit so the cut can be reported", () => {
    const long = "x".repeat(500);
    const patch = formatTaskPatch(
      [file({ current: `${long}\n` }), file({ relative: "b.ts", current: "b\n" })],
      100,
    );
    expect(patch).toHaveLength(100);
    expect(patch).not.toContain("b.ts");
  });
});

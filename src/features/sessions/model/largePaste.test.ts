import { describe, expect, it } from "vitest";
import {
  formatPasteSize,
  isLargePaste,
  LARGE_PASTE_BYTES,
  pastedFileName,
  pastedFirstLine,
  pastedTextFile,
} from "./largePaste";

describe("isLargePaste", () => {
  it("returns false below the threshold and true at or above it for ASCII", () => {
    expect(isLargePaste("")).toBe(false);
    expect(isLargePaste("a".repeat(10 * 1024))).toBe(false);
    expect(isLargePaste("a".repeat(LARGE_PASTE_BYTES - 1))).toBe(false);
    expect(isLargePaste("a".repeat(LARGE_PASTE_BYTES))).toBe(true);
    expect(isLargePaste("a".repeat(LARGE_PASTE_BYTES + 1))).toBe(true);
  });

  it("measures UTF-8 byte length when multibyte characters cross the threshold", () => {
    // Each CJK character is 3 UTF-8 bytes; 10_923 chars = 32_769 bytes >= 32_768.
    const cjkOver = "漢".repeat(Math.ceil(LARGE_PASTE_BYTES / 3));
    expect(cjkOver.length).toBeLessThan(LARGE_PASTE_BYTES);
    expect(isLargePaste(cjkOver)).toBe(true);

    const cjkUnder = "漢".repeat(Math.floor((LARGE_PASTE_BYTES - 1) / 3));
    expect(isLargePaste(cjkUnder)).toBe(false);

    // 2-byte characters just below the byte threshold stay false.
    const latinUnder = "é".repeat(LARGE_PASTE_BYTES / 2 - 1);
    expect(isLargePaste(latinUnder)).toBe(false);
    const latinAt = "é".repeat(LARGE_PASTE_BYTES / 2);
    expect(isLargePaste(latinAt)).toBe(true);
  });
});

describe("pastedFirstLine", () => {
  it("returns the first non-blank line trimmed", () => {
    expect(pastedFirstLine("\n\n   \t\r\n  Error: failed to connect  \nline 2")).toBe(
      "Error: failed to connect",
    );
  });

  it("truncates long lines to 120 characters with an ellipsis", () => {
    const exact = "x".repeat(120);
    expect(pastedFirstLine(exact)).toBe(exact);

    const over = "y".repeat(121);
    expect(pastedFirstLine(over)).toBe(`${"y".repeat(120)}…`);
  });

  it("returns an empty string when the text is blank", () => {
    expect(pastedFirstLine("  \n\t\r\n  ")).toBe("");
  });
});

describe("pastedFileName", () => {
  it("uses the first four normalized words of the first line", () => {
    expect(
      pastedFileName("\n  Error: Cannot read property 'foo' of undefined\nmore"),
    ).toBe("pasted-error-cannot-read-property.txt");
  });

  it("normalizes diacritics with NFKD and keeps ASCII alphanumeric runs", () => {
    expect(pastedFileName("Café Naïve Résumé 2026 extra")).toBe(
      "pasted-cafe-naive-resume-2026.txt",
    );
  });

  it("falls back to pasted-text.txt when no alphanumeric words exist", () => {
    expect(pastedFileName("   \n--- === !!!")).toBe("pasted-text.txt");
    expect(pastedFileName("")).toBe("pasted-text.txt");
  });
});

describe("pastedTextFile", () => {
  it("creates a text/plain File with the derived name and content", async () => {
    const text = "Server log output\nline 2";
    const file = pastedTextFile(text);
    expect(file).toBeInstanceOf(File);
    expect(file.name).toBe("pasted-server-log-output.txt");
    expect(file.type).toBe("text/plain");
    expect(file.size).toBe(new TextEncoder().encode(text).byteLength);
  });
});

describe("formatPasteSize", () => {
  it("formats kilobytes rounded under 1 MB and megabytes with one decimal at or above 1 MB", () => {
    expect(formatPasteSize(40 * 1024)).toBe("40 KB");
    expect(formatPasteSize(200 * 1024)).toBe("200 KB");
    expect(formatPasteSize(1024 * 1024)).toBe("1.0 MB");
    expect(formatPasteSize(1.5 * 1024 * 1024)).toBe("1.5 MB");
  });
});

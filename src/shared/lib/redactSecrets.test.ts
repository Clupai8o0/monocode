import { expect, it } from "vitest";
import { redactSecrets, verificationTail } from "./redactSecrets";

it("masks overlapping assignments as one run and preserves the next line", () => {
  const output = redactSecrets("TOKEN=abc;PASSWORD= my-password\nDone", () => "«redacted»");
  expect(output).toBe("«redacted»\nDone");
});

it("rescans when removing a match joins a new credential", () => {
  expect(redactSecrets('TO--token "abc"KEN=secretvalue\nDone', () => "")).toBe("\nDone");
});

it("withholds the output if replacements never settle", () => {
  let count = 0;
  expect(redactSecrets("TOKEN=start", () => `TOKEN=${++count}`)).toBe("«redacted»");
});

it("bounds pathological overlaps without skipping matches on the next call", () => {
  const redact = (text: string) => redactSecrets(text, () => "«redacted»");
  expect(redact("TOKEN=x;".repeat(8192) + "PASSWORD= pw123\nDone")).toBe("«redacted»");
  expect(redact("TOKEN=secretvalue\nDone")).toBe("«redacted»\nDone");
});

it("redacts a new word boundary created by taking the saved tail", () => {
  const output = verificationTail("x" + "TOKEN=abc\n".padEnd(8000, "."));
  expect(output.includes("abc")).toBe(false);
  expect(output).toHaveLength(8000);
  expect(verificationTail(output)).toBe(output);
});

it("withholds output when the pipe mask has lost alignment", () => {
  expect(verificationTail("log: TOKEN=secretvalue", new Uint8Array(3))).toBe("«redacted»");
});

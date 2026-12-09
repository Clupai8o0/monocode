/** Byte threshold above which pasted text is attached as a `.txt` file. */
export const LARGE_PASTE_BYTES = 32 * 1024;

const FIRST_LINE_MAX = 120;
const ONE_KB = 1024;
const ONE_MB = 1024 * 1024;
const UTF8_ENCODER = new TextEncoder();

export type LargePaste = {
  attachmentId: string;
  text: string;
  firstLine: string;
  size: number;
};

/**
 * True when `text` encodes to at least `LARGE_PASTE_BYTES` UTF-8 bytes.
 * Uses character-length bounds to avoid encoding on the common fast paths.
 */
export function isLargePaste(text: string): boolean {
  if (text.length >= LARGE_PASTE_BYTES) return true;
  if (text.length * 3 < LARGE_PASTE_BYTES) return false;
  return UTF8_ENCODER.encode(text).byteLength >= LARGE_PASTE_BYTES;
}

/** First non-blank line trimmed, cut to 120 characters with an ellipsis. */
export function pastedFirstLine(text: string): string {
  let start = 0;
  while (start < text.length) {
    let end = text.length;
    for (let i = start; i < text.length; i++) {
      const code = text.charCodeAt(i);
      if (code === 10 || code === 13) {
        end = i;
        break;
      }
    }
    const line = text.slice(start, end).trim();
    if (line) {
      return line.length > FIRST_LINE_MAX
        ? `${line.slice(0, FIRST_LINE_MAX)}…`
        : line;
    }
    start = end + 1;
    if (
      start < text.length &&
      text.charCodeAt(end) === 13 &&
      text.charCodeAt(start) === 10
    ) {
      start += 1;
    }
  }
  return "";
}

/** Derive a short ASCII `.txt` filename from the first line of pasted text. */
export function pastedFileName(text: string): string {
  const first = pastedFirstLine(text);
  if (!first) return "pasted-text.txt";
  const words = first
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .match(/[a-z0-9]+/g);
  if (!words || words.length === 0) return "pasted-text.txt";
  return `pasted-${words.slice(0, 4).join("-")}.txt`;
}

/** Wrap pasted text in a `text/plain` File named after its first line. */
export function pastedTextFile(text: string): File {
  return new File([text], pastedFileName(text), { type: "text/plain" });
}

/** Format byte size as rounded KB under 1 MB, or one-decimal MB at or above. */
export function formatPasteSize(bytes: number): string {
  if (bytes < ONE_MB) {
    return `${Math.round(bytes / ONE_KB)} KB`;
  }
  return `${(bytes / ONE_MB).toFixed(1)} MB`;
}

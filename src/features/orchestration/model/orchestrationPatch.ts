import { lineDiff } from "../../source-control/model/lineDiff";

export type PatchFile = {
  relative: string;
  status: string;
  original: string;
  current: string;
  binary: boolean;
  tooLarge: boolean;
};

/** One past the reviewer's cap, so the prompt can say the diff was cut. */
export const TASK_PATCH_LIMIT = 120_001;

function lines(text: string, prefix: string): string {
  if (!text) return "";
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  const marked = body
    .split("\n")
    .map((line) => `${prefix}${line}`)
    .join("\n");
  return text.endsWith("\n")
    ? `${marked}\n`
    : `${marked}\n\\ No newline at end of file\n`;
}

function lineAt(text: string, offset: number): number {
  let line = 1;
  for (let index = text.indexOf("\n"); index !== -1 && index < offset; ) {
    line++;
    index = text.indexOf("\n", index + 1);
  }
  return line;
}

/** A plain patch for a reviewer; binary and oversized files are named, not inlined. */
export function formatTaskPatch(
  files: readonly PatchFile[],
  limit = TASK_PATCH_LIMIT,
): string {
  let patch = "";
  for (const file of files) {
    if (patch.length >= limit) break;
    patch += `--- a/${file.relative}\n+++ b/${file.relative} (${file.status})\n`;
    if (file.binary) {
      patch += "Binary file changed\n";
      continue;
    }
    if (file.tooLarge) {
      patch += "File too large to show\n";
      continue;
    }
    for (const change of lineDiff(file.original, file.current)) {
      const removed = file.original.slice(change.fromA, change.toA);
      const added = file.current.slice(change.fromB, change.toB);
      patch += `@@ -${lineAt(file.original, change.fromA)} +${lineAt(file.current, change.fromB)} @@\n`;
      patch += lines(removed, "-") + lines(added, "+");
      if (patch.length >= limit) break;
    }
  }
  return patch.slice(0, limit);
}

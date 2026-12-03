/** Strip volatile details before hashing so moved lines and new ids group together. */
export function maskMessage(message: string): string {
  return message
    .replace(
      /(?:\b[A-Za-z]:[\\/]|(?:file|https?):\/\/|~?\/|\.{1,2}\/|\b[\w.-]+[\\/])[^\s"'<>()[\]{},;]+/g,
      "<path>",
    )
    .replace(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/gi, "<id>")
    .replace(/\b(?:0x[0-9a-f]+|[0-9a-f]{8,})\b/gi, "<id>")
    .replace(/\d+/g, "<n>");
}

function firstFunction(stack?: string): string {
  for (const line of stack?.split("\n") ?? []) {
    const v8 = /^\s*at\s+(?:async\s+)?(.+?)\s+\(/.exec(line);
    if (v8) {
      return v8[1];
    }
    if (/^\s*at\s/.test(line)) {
      return "<anonymous>";
    }
    const webkit = /^\s*([^@\s]*)@(?:.+:\d+(?::\d+)?|\[native code\])\s*$/.exec(
      line,
    );
    if (webkit) {
      return webkit[1] || "<anonymous>";
    }
  }
  return "";
}

export function fingerprint(
  where: string,
  message: string,
  stack?: string,
): string {
  const source = `${where}\n${maskMessage(message)}\n${firstFunction(stack)}`;
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(source)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

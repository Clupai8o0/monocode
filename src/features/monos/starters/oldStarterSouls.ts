/**
 * Fingerprints of the starter texts as they were before the Monos got plain
 * names. Text is replaced, or a duplicate dropped, only on an exact match, so
 * anything the user wrote is kept.
 */
export const OLD_SOUL_HASHES: Record<string, string> = {
  "monocode.starter.kickoff": "677b0d51",
  "monocode.starter.maker": "e87c3706",
  "monocode.starter.sweep": "c339f925",
  "monocode.starter.dojo": "98321d34",
  "monocode.starter.graft": "aff980a0",
  "monocode.starter.auditor": "3eda4852",
};

/** FNV-1a, 32 bits. */
export function soulHash(text: string): string {
  let hash = 0x811c9dc5;
  for (const byte of new TextEncoder().encode(text)) {
    hash = Math.imul(hash ^ byte, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function isOldSoul(key: string, text: unknown): boolean {
  return typeof text === "string" && soulHash(text) === OLD_SOUL_HASHES[key];
}

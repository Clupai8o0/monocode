const SECRETS: RegExp[] = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /\b(?:sk|pk|rk)-[A-Za-z0-9_-]{16,}/g,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
  /\bauthorization["']?\s*[:=][^\r\n]*/gi,
  /\bbearer[ \t]+\S+/gi,
  /\b(?:\w+_)?(?:password|passwd|secret|token|api[_-]?key|accessToken|refreshToken|secret[_-]?access[_-]?key|(?:database|db)[_-]?(?:url|uri|dsn))["']?\s*[:=]\s*(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi,
  /--(?:password|passwd|secret|token|api[_-]?key|access-token)\s+(?:"[^"\r\n]*"|'[^'\r\n]*'|\S+)/gi,
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb|rediss?|mssql|sqlserver|cockroachdb)(?:\+[\w-]+)?:\/\/[^\s"']+/gi,
];

/** Mark matches in the original text, preserving offsets even when patterns overlap. */
export function secretMask(text: string): Uint8Array {
  const mask = new Uint8Array(text.length);
  for (const pattern of SECRETS) {
    for (const match of text.matchAll(pattern)) {
      mask.fill(1, match.index, match.index + match[0].length);
    }
  }
  return mask;
}

/** Anything that looks like a credential, replaced before it reaches disk. */
export function redactSecrets(
  text: string,
  mask: (length: number) => string = (length) => `«redacted ${length} chars»`,
): string {
  return SECRETS.reduce(
    (out, pattern) =>
      out.replace(pattern, (match) => mask(match.length)),
    text,
  );
}

export const VERIFICATION_TAIL_LENGTH = 8000;

/** Both verification runners retain context until credentials have been masked. */
export function verificationTail(output: string): string {
  return redactSecrets(output).slice(-VERIFICATION_TAIL_LENGTH);
}

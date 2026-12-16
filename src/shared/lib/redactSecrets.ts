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

/** Both verification runners retain context until credentials have been masked. */
export function verificationTail(output: string): string {
  return redactSecrets(output).slice(-8000);
}

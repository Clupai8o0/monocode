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

/** Mark matches without changing offsets or erasing another view's matches. */
export function secretMask(text: string, mask: Uint8Array = new Uint8Array(text.length)): Uint8Array {
  if (mask.length !== text.length) {
    return new Uint8Array(text.length).fill(1);
  }
  // Repeated prefixes can match the entire remaining suffix at every start.
  // Bound that work relative to input size and hide the whole view on overflow.
  let budget = 32 * text.length;
  for (const pattern of SECRETS) {
    pattern.lastIndex = 0;
    let match;
    while ((match = pattern.exec(text))) {
      budget -= match[0].length;
      if (budget < 0) {
        return mask.fill(1);
      }
      mask.fill(1, match.index, pattern.lastIndex);
      // The next assignment can start inside this one's unquoted value.
      pattern.lastIndex = match.index + 1;
    }
  }
  return mask;
}

const describeSecret = (length: number) => `«redacted ${length} chars»`;

function collapseRuns(text: string, mask: Uint8Array, replace: (length: number) => string): string {
  let from = 0;
  let result = "";
  for (let start = mask.indexOf(1); start !== -1; start = mask.indexOf(1, from)) {
    result += text.slice(from, start);
    from = mask.indexOf(0, start);
    if (from === -1) {
      from = text.length;
    }
    result += replace(from - start);
  }
  return result + text.slice(from);
}

function redactUntilStable(
  text: string,
  replace: (length: number) => string,
  limit = Infinity,
  initialMask?: Uint8Array,
): string {
  for (let pass = 0; pass < 6; pass++) {
    const mask = secretMask(text, pass === 0 ? initialMask : undefined);
    const next = collapseRuns(text, mask, replace);
    // Both collapsing a run and cutting the tail can create a new match.
    if (next !== text) {
      text = next;
    } else if (text.length > limit) {
      text = text.slice(-limit);
    } else {
      return text;
    }
  }
  // Never return an unchecked intermediate result if the passes run out.
  return "«redacted»";
}

/** Anything that looks like a credential, replaced before it reaches disk. */
export function redactSecrets(text: string, mask = describeSecret): string {
  return redactUntilStable(text, mask);
}

export const VERIFICATION_TAIL_LENGTH = 8000;

/** Both verification runners retain context until credentials have been masked. */
export function verificationTail(output: string, pipeMask?: Uint8Array): string {
  const replace = pipeMask ? () => "«redacted»" : describeSecret;
  return redactUntilStable(output, replace, VERIFICATION_TAIL_LENGTH, pipeMask);
}

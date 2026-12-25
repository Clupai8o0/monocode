/**
 * Which sessions keep one check under Full access: a shell command that
 * cannot be undone still asks first (`dangerousCommand.ts`). The app says
 * which sessions those are (its Monos and their habit runs); until it does,
 * none are, so Full access means what it always did.
 */
let guarded: (sessionId: string) => boolean = () => false;

export function setDangerGuard(test: (sessionId: string) => boolean): void {
  guarded = test;
}

/** The providers whose adapters hold such a command for the user. */
export function enforcesDangerGuard(harness: unknown): boolean {
  return harness === "claude" || harness === "codex";
}

export function dangerGuarded(sessionId: string): boolean {
  try {
    return guarded(sessionId);
  } catch {
    return false;
  }
}

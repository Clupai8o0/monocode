function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function text(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value.trim() : undefined;
}

/** What Claude's `initialize` reply says about Remote Control, if present. */
export function initializeVerdict(
  reply: Record<string, unknown>,
): { auto: boolean; available: boolean } | undefined {
  const rec = record(reply);
  if (!rec) {
    return undefined;
  }
  if (
    !("remote_control_auto_enable" in rec) &&
    !("remote_control_available" in rec)
  ) {
    return undefined;
  }
  return {
    auto: rec.remote_control_auto_enable === true,
    available: rec.remote_control_available !== false,
  };
}

/** The request that turns Remote Control on or off. */
export function remoteControlSwitch(
  enabled: boolean,
): Record<string, unknown> {
  return { subtype: "remote_control", enabled };
}

/** First https session or connect link from a Remote Control reply payload. */
export function remoteControlLink(
  reply: Record<string, unknown>,
): string | undefined {
  const rec = record(reply);
  if (!rec) {
    return undefined;
  }
  return [rec.session_url, rec.connect_url]
    .map(text)
    .find((link) => link !== undefined && /^https:\/\//.test(link));
}
const READ_ACTIONS = new Set([
  "--help",
  "models.list",
  "monos.list",
  "monos.all",
  "projects.look",
  "chats.recent",
  "chats.read",
  "sessions.list",
  "sessions.read",
  "worktrees.list",
  "folders.list",
  "notes.list",
  "notes.read",
  "artifacts.list",
  "artifacts.read",
  "soul.read",
  "memory.read",
  "memory.search",
  "habits.list",
]);

/** Only the exact POSIX invocation supplied by the app. Never trust a display title,
 * a shortened preview, an arbitrary executable named monocode or an input file. */
export function habitAppRead(cli: string | undefined, raw: unknown): boolean {
  if (!cli || !/^'?\//.test(cli)) return false;
  if (Array.isArray(raw)) {
    if (
      raw.length !== 3 ||
      !/^\/bin\/(?:ba|z)?sh$/.test(raw[0]) ||
      !["-c", "-lc"].includes(raw[1])
    )
      return false;
    raw = raw[2];
  }
  if (typeof raw !== "string" || !raw.startsWith(cli + " ")) return false;
  const args = raw.slice(cli.length + 1);
  const match = /^([a-z.]+|--help)(?: --json '([^'\r\n]+)')?$/.exec(args);
  if (!match || !READ_ACTIONS.has(match[1])) return false;
  if (!match[2]) return true;
  try {
    const input: unknown = JSON.parse(match[2]);
    return !!input && typeof input === "object" && !Array.isArray(input);
  } catch {
    return false;
  }
}

/** ACP providers can offer standing permission. Select only a one-time grant. */
export function habitReadOption(
  cli: string | undefined,
  params: unknown,
): string | null {
  if (!cli) return null;
  const request = params as {
    toolCall?: { kind?: string; rawInput?: Record<string, unknown> };
    options?: { optionId?: string; kind?: string }[];
  } | null;
  const tool = request?.toolCall;
  const input = tool?.rawInput;
  if (
    tool?.kind !== "execute" ||
    !Array.isArray(request?.options) ||
    !input ||
    !habitAppRead(cli, input.command)
  )
    return null;
  // A separate argv, script, environment or sandbox override changes what runs.
  const fields = [
    "command",
    "description",
    "cwd",
    "workdir",
    "timeout",
    "timeout_ms",
  ];
  if (Object.keys(input).some((key) => !fields.includes(key))) return null;
  const once = request.options.find((option) => option?.kind === "allow_once");
  return typeof once?.optionId === "string" ? once.optionId : null;
}

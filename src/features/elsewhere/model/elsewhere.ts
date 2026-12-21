import type { ElsewhereSession, Turn } from "./types";

const agents = {
  claude: "Claude",
  codex: "Codex",
  opencode: "OpenCode",
  dsh: "dsh",
  kimi: "kimi",
  grok: "grok",
  agy: "agy",
};

export function agentLabel({ agent, account }: ElsewhereSession): string {
  return account ? `${agents[agent]} · ${account}` : agents[agent];
}

export function ageLabel(at: number | undefined, now = Date.now()): string {
  if (at == null) return "";
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  return hours < 48 ? `${hours}h ago` : `${Math.floor(hours / 24)}d ago`;
}

export function sortRows(rows: readonly ElsewhereSession[]): ElsewhereSession[] {
  return [...rows].sort(
    (a, b) =>
      Number(a.state === "handed-over") - Number(b.state === "handed-over") ||
      (b.updatedAt ?? b.startedAt ?? 0) - (a.updatedAt ?? a.startedAt ?? 0),
  );
}

export function rowKey(row: ElsewhereSession): string {
  return `${row.projectId}\0${row.id}`;
}

/** Rust's cursor is exclusive. Only collapse an overlap with a matching timestamp:
 * adjacent messages can have identical text, especially tool calls. */
export function prependTurns(older: Turn[], current: Turn[]): Turn[] {
  for (let n = Math.min(older.length, current.length); n > 0; n--) {
    const tail = older.slice(-n);
    const matches = tail.every((turn, i) => {
      const other = current[i];
      return turn.role === other.role && turn.at === other.at && turn.text === other.text;
    });
    if (matches && tail.some((turn) => turn.at != null)) {
      return [...older.slice(0, -n), ...current];
    }
  }
  return [...older, ...current];
}

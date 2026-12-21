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

/** Rust's cursor is exclusive, so pages never overlap: identical adjacent turns are real. */
export function prependTurns(older: Turn[], current: Turn[]): Turn[] {
  return [...older, ...current];
}

export type ProjectRef = { projectId: string; cwd: string };

export type ElsewhereSession = ProjectRef & {
  id: string;
  agent: "claude" | "codex" | "opencode" | "dsh" | "kimi" | "grok" | "agy";
  account?: "main" | "cx" | "plus" | "codex-3";
  name?: string;
  branch?: string;
  state: "running" | "idle" | "handed-over";
  startedAt?: number;
  updatedAt?: number;
  note?: string;
  handoffPath?: string;
  hasTranscript: boolean;
};

export type ElsewhereList = { sessions: ElsewhereSession[]; tookMs: number };

export type Turn = {
  role: "user" | "assistant" | "tool";
  text: string;
  at?: number;
};

export type TranscriptPage = {
  turns: Turn[];
  before?: number;
  handoff?: { path: string; text: string };
  truncated?: boolean;
  tookMs: number;
};

/**
 * The JSON Claude Code pipes into a status line, rebuilt from what MonoCode
 * knows about a session, plus the artifact links it produced and the hook that
 * polls the user's status script for Claude sessions.
 */

import { useEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { usePowerSaving } from "../../power/model/powerMode";
import type {
  ProviderRateLimits,
  RateLimitWindow,
} from "../../providers/model/rateLimits";
import { useCachedRateLimits } from "../../providers/model/rateLimitsCache";
import { nativeModelId, resolveModel } from "./models";
import type { Block, HarnessId } from "./session";

const REFRESH_MS = 30_000;
const MAX_LINKS = 6;
const EMPTY_LINKS: string[] = [];

export type StatusInputSession = {
  id: string;
  cwd: string;
  worktreeCwd?: string;
  providerSessionId?: string;
  modelSettings: Record<string, string>;
  context?: { used: number; window?: number };
};

export type StatusSession = StatusInputSession & {
  harness: HarnessId;
  model: string;
  providerAccountId?: string;
  busy?: boolean;
  blocks: readonly Block[];
};

export type StatusModel = { id: string; name: string };

/** What the status script sends for the composer layout. */
export type StatusData = {
  account?: string;
  compactions: number;
  /** Tokens at which Claude Code auto-compacts, when the account sets it. */
  compactAt?: number;
};

export type SessionStatus = {
  /** The composer layout's data; null until it arrives or from an older script. */
  data: StatusData | null;
  /** The script's raw output, drawn as ANSI when it is not data. */
  line: string | null;
  links: string[];
  limits?: ProviderRateLimits;
};

function rateLimitWindow(limit: RateLimitWindow | null | undefined) {
  if (!limit) {
    return undefined;
  }
  return {
    used_percentage: limit.usedPercent,
    ...(limit.resetsAt ? { resets_at: Math.round(limit.resetsAt / 1000) } : {}),
  };
}

export function buildStatusInput(
  session: StatusInputSession,
  model: StatusModel,
  limits?: ProviderRateLimits,
): Record<string, unknown> {
  const cwd = session.worktreeCwd || session.cwd;
  const sid = session.providerSessionId;
  const input: Record<string, unknown> = {
    hook_event_name: "Status",
    cwd,
    workspace: { current_dir: cwd, project_dir: session.cwd },
    model: { id: model.id, display_name: model.name },
  };
  // The runner adds transcript_path; it knows the home folder.
  if (sid) {
    input.session_id = sid;
  }
  const effort = session.modelSettings.effort;
  if (effort) {
    input.effort = { level: effort };
  }
  const context = session.context;
  if (context && context.used > 0) {
    input.context_window = {
      ...(context.window ? { context_window_size: context.window } : {}),
      ...(context.window
        ? {
            used_percentage: Math.min(
              100,
              (context.used / context.window) * 100,
            ),
          }
        : {}),
      current_usage: { input_tokens: context.used },
    };
  }
  const five = rateLimitWindow(limits?.session);
  const week = rateLimitWindow(limits?.weekly);
  if (five || week) {
    input.rate_limits = {
      ...(five ? { five_hour: five } : {}),
      ...(week ? { seven_day: week } : {}),
    };
  }
  return input;
}

const ARTIFACT_URL =
  /https:\/\/claude\.ai\/(?:code\/)?artifact\/[A-Za-z0-9_-]+/g;

/** Every claude.ai artifact link in the session, newest first, without repeats. */
export function artifactLinks(blocks: readonly Block[]): string[] {
  const seen = new Set<string>();
  const links: string[] = [];
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    const texts = [block.text, block.tool?.detail, block.tool?.preview?.output];
    for (const text of texts) {
      if (typeof text !== "string") {
        continue;
      }
      for (const match of text.matchAll(ARTIFACT_URL)) {
        if (seen.has(match[0])) {
          continue;
        }
        seen.add(match[0]);
        links.push(match[0]);
      }
    }
  }
  return links;
}

/** Short chip label: the artifact id's first characters. */
export function artifactLabel(url: string): string {
  const id = url.slice(url.lastIndexOf("/") + 1);
  return id.length > 8 ? id.slice(0, 8) : id;
}

function positiveInt(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) && value > 0
    ? Math.floor(value)
    : 0;
}

/** The composer layout's JSON, or null for an older script's ANSI line. */
export function parseStatusData(output: string): StatusData | null {
  const text = output.trim();
  if (!text.startsWith("{")) {
    return null;
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    // Non-JSON output is drawn as a legacy ANSI status line.
    return null;
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return null;
  }
  const data = raw as Record<string, unknown>;
  const account =
    typeof data.account === "string" && data.account.trim()
      ? data.account.trim()
      : undefined;
  const compactAt = positiveInt(data.compact_at);
  return {
    ...(account ? { account } : {}),
    compactions: positiveInt(data.compactions),
    ...(compactAt ? { compactAt } : {}),
  };
}

/**
 * Runs the user's Claude Code status script for a local Claude session and gathers
 * artifact links for every harness. Other providers never run Claude's status
 * script or inherit its account/compaction metadata.
 */
export function useSessionStatus(
  session: StatusSession | undefined,
  visible: boolean,
  remote = false,
): SessionStatus | null {
  const powerSaving = usePowerSaving();
  const hasSession = session != null;
  const claude = !remote && session?.harness === "claude";
  const rateLimitHarness =
    !remote &&
    session &&
    (session.harness === "codex" ||
      session.harness === "opencode" ||
      session.harness === "devin")
      ? session.harness
      : null;
  // Hooks must run unconditionally; only Codex-family harnesses surface limits.
  const limits = useCachedRateLimits(
    rateLimitHarness ?? "claude",
    session?.providerAccountId ?? "default",
  );
  const [result, setResult] = useState<{
    sessionId: string;
    accountId: string | null;
    line: string | null;
  } | null>(null);
  const line =
    claude &&
    session &&
    result?.sessionId === session.id &&
    result.accountId === (session.providerAccountId ?? null)
      ? result.line
      : null;
  const data = useMemo(() => (line ? parseStatusData(line) : null), [line]);
  const latest = useRef(0);

  const sessionId = session?.id ?? "";
  const cwd = session ? session.worktreeCwd || session.cwd : "";
  const accountId = session?.providerAccountId ?? null;
  const busy = Boolean(session?.busy);

  const input = useMemo(() => {
    if (!claude || !session) {
      return null;
    }
    const model = resolveModel(session.harness, session.model);
    return JSON.stringify({
      ...buildStatusInput(
        session,
        { id: nativeModelId(session.model), name: model.name },
        limits,
      ),
      // Model, effort, branch, context and limits are already on screen.
      layout: "composer",
    });
    // Only the fields the status line reads; the whole session changes on every token.
  }, [
    claude,
    session?.id,
    session?.harness,
    session?.model,
    session?.cwd,
    session?.worktreeCwd,
    session?.providerSessionId,
    session?.modelSettings,
    session?.context,
    limits,
  ]);

  useEffect(() => {
    if (!input || !visible || powerSaving || !sessionId) {
      return;
    }
    let cancelled = false;
    const refresh = () => {
      if (typeof document !== "undefined" && document.hidden) {
        return;
      }
      // Only the newest call may set the line, so a slow older run can't win.
      const call = ++latest.current;
      invoke<string | null>("statusline_run", { cwd, input, accountId })
        .then((next) => {
          if (!cancelled && call === latest.current) {
            setResult({ sessionId, accountId, line: next ?? null });
          }
        })
        .catch(() => {
          // Keep the last good line; a missing or broken status script must not blank it.
        });
    };
    refresh();
    const timer = window.setInterval(refresh, REFRESH_MS);
    const onVisibilityChange = () => {
      if (!document.hidden) {
        refresh();
      }
    };
    if (typeof document !== "undefined") {
      document.addEventListener("visibilitychange", onVisibilityChange);
    }
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      if (typeof document !== "undefined") {
        document.removeEventListener("visibilitychange", onVisibilityChange);
      }
    };
    // `busy` refreshes when a turn starts and ends.
  }, [input, visible, powerSaving, busy, cwd, accountId, sessionId]);

  const blocks = session?.blocks;
  // Keyed by content: `blocks` changes on every streamed token.
  const linkKey = useMemo(
    () => (blocks ? artifactLinks(blocks).slice(0, MAX_LINKS).join("\n") : ""),
    [blocks],
  );
  const links = useMemo(
    () => (linkKey ? linkKey.split("\n") : EMPTY_LINKS),
    [linkKey],
  );

  return useMemo(() => {
    if (!hasSession) {
      return null;
    }
    return {
      data: claude ? data : null,
      line: claude ? line : null,
      links,
      ...(rateLimitHarness ? { limits } : {}),
    };
  }, [hasSession, claude, data, line, links, limits, rateLimitHarness]);
}

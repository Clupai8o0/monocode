import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useState } from "react";
import {
  mcpConfig,
  type McpCaller,
  type McpLevel,
} from "../../agent-app/model/mcpAccess";
import { operatorProjectClient } from "../../agent-app/model/operatorPolicy";
import { loadOperatorPolicy } from "../../agent-app/data/operatorPolicyStore";
import {
  loadRecents,
  looksLikeProject,
  type RecentProject,
} from "../../projects/model/recents";
import { pathKey, prettyCwd, projectName } from "../../../shared/lib/paths";
import { Check, CircleX, Copy, Loader } from "../../../shared/ui/icons";

export type McpClient = McpCaller & { createdAt: number };

export type McpAccessState = {
  enabled: boolean;
  clients: McpClient[];
  command: string;
  endpointFile: string;
};

export type CreatedMcpClient = {
  client: McpClient;
  token: string;
  command: string;
  endpointFile: string;
};

export type McpLogEntry = {
  at: number;
  client: string;
  action: string;
  target: string | null;
  ok: boolean;
  error: string | null;
};

export const MCP_LEVELS: readonly {
  id: McpLevel;
  label: string;
  note: string;
}[] = [
  { id: "read", label: "Read only", note: "List sessions and read them." },
  {
    id: "supervised",
    label: "Supervised",
    note: "Also start, message and stop sessions that ask before acting.",
  },
  {
    id: "full",
    label: "Full access",
    note: "Also sessions that run without asking. Only for agents you trust.",
  },
];

const LEARNING = {
  off: { label: "Off", note: "The agent cannot see your roadmaps or progress." },
  read: { label: "Read", note: "The agent can read roadmaps, cards and progress." },
  edit: {
    label: "Edit roadmaps",
    note: "The agent can read progress and edit roadmaps, steps, links and cards.",
  },
} as const;

const ACTION_WORDS: Record<string, string> = {
  "mcp.whoami": "checked allowed projects",
  "sessions.list": "listed sessions",
  "sessions.read": "read a session",
  "sessions.start": "started a session",
  "sessions.send": "messaged a session",
  "sessions.stop": "stopped a session",
  "learn.status": "checked learning progress",
  "learn.pack.read": "read a roadmap",
  "learn.roadmap.save": "saved a roadmap",
};

const LOG_LIMIT = 20;

const PRESS =
  "transition-[background-color,color,transform] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-accent";

function choiceClass(selected: boolean) {
  return `rounded-lg px-2.5 py-2 text-left ${PRESS} ${
    selected ? "bg-accent/15" : "bg-content/[0.04] hover:bg-content/[0.07]"
  }`;
}

function errorText(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function mcpActionText(action: string): string {
  return ACTION_WORDS[action] ?? `tried ${action}`;
}

function targetSuffix(entry: McpLogEntry): string {
  if (!entry.target) return "";
  if (
    entry.action === "sessions.list" ||
    entry.action === "sessions.start" ||
    entry.target.includes("/") ||
    entry.target.includes("\\")
  ) {
    return `in ${projectName(entry.target)}`;
  }
  return entry.target;
}

function timeAgo(at: number, now: number): string {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  return `${Math.floor(hours / 24)}d ago`;
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      onClick={() => {
        void navigator.clipboard
          ?.writeText(text)
          .then(() => setCopied(true))
          .catch(() => {});
      }}
      className={`inline-flex h-6 items-center gap-1 rounded-md bg-content/10 px-1.5 text-[11px] text-content hover:bg-content/15 ${PRESS}`}
    >
      {copied ? (
        <Check className="size-3" aria-hidden />
      ) : (
        <Copy className="size-3" aria-hidden />
      )}
      {copied ? "Copied" : label}
    </button>
  );
}

/** Shown once after creating a client; closing forgets the token from state. */
function CreatedClientCard({
  created,
  onClose,
}: {
  created: CreatedMcpClient;
  onClose: () => void;
}) {
  const config = mcpConfig(created);
  return (
    <div
      data-mcp-created=""
      className="flex flex-col gap-2.5 rounded-xl bg-accent/[0.08] px-3.5 py-3"
    >
      <div>
        <p className="text-[13px] font-medium text-content">
          Add this to {created.client.name}&apos;s config
        </p>
        <p className="mt-0.5 text-[12px] text-content/55">
          The token is shown only this once. Keep it out of anything you share.
          MonoCode has to be running for calls to work.
        </p>
      </div>
      {(
        [
          ["Claude, dsh, grok and most agents (JSON)", config.json],
          ["Codex (~/.codex/config.toml)", config.toml],
        ] as const
      ).map(([label, text]) => (
        <div key={label}>
          <div className="mb-1 flex items-center justify-between gap-2">
            <span className="text-[11px] text-content/55">{label}</span>
            <CopyButton text={text} label="Copy" />
          </div>
          <pre className="max-h-40 overflow-auto rounded-lg bg-content/[0.06] px-2.5 py-2 font-mono text-[11px] leading-relaxed text-content/85">
            {text}
          </pre>
        </div>
      ))}
      <button
        type="button"
        onClick={onClose}
        className={`h-7 w-fit rounded-lg bg-content/10 px-2.5 text-[12px] font-medium text-content hover:bg-content/15 ${PRESS}`}
      >
        Close
      </button>
    </div>
  );
}

/** Settings > MCP: manage outside agents reaching MonoCode over MCP. */
export function McpAccessSection({
  recents = [],
}: {
  recents?: readonly RecentProject[];
}) {
  const [enabled, setEnabled] = useState(false);
  const [clients, setClients] = useState<McpClient[]>([]);
  const [log, setLog] = useState<McpLogEntry[]>([]);
  const [created, setCreated] = useState<CreatedMcpClient | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [now, setNow] = useState(Date.now);

  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  // Safest level first: wider access is a deliberate choice.
  const [level, setLevel] = useState<McpLevel>("read");
  const [learn, setLearn] = useState<McpCaller["learn"]>("off");
  const [chosen, setChosen] = useState<readonly string[]>([]);
  const [confirmRevoke, setConfirmRevoke] = useState<string | null>(null);
  const [clientMixWarning, setClientMixWarning] = useState<string | null>(null);

  const projects = useMemo(() => {
    const seen = new Set<string>();
    const paths: string[] = [];
    for (const entry of [...recents, ...loadRecents()]) {
      if (!looksLikeProject(entry.path)) continue;
      const key = pathKey(entry.path);
      if (seen.has(key)) continue;
      seen.add(key);
      paths.push(entry.path);
    }
    return paths;
  }, [recents, adding]);

  const refresh = useCallback(async () => {
    setNow(Date.now());
    const [nextState, nextLog] = await Promise.all([
      invoke<McpAccessState>("mcp_access_state"),
      invoke<McpLogEntry[]>("mcp_access_log", { limit: LOG_LIMIT }),
    ]);
    if (nextState) {
      setEnabled(Boolean(nextState.enabled));
      setClients(Array.isArray(nextState.clients) ? nextState.clients : []);
    }
    if (Array.isArray(nextLog)) {
      setLog(nextLog);
    }
  }, []);

  useEffect(() => {
    let live = true;
    void refresh().catch((cause) => {
      if (live) setError(errorText(cause));
    });
    return () => {
      live = false;
    };
  }, [refresh]);

  useEffect(() => {
    if (!chosen.length || (chosen.length === 1 && learn === "off")) {
      setClientMixWarning(null);
      return;
    }
    let live = true;
    const canonical = (path: string) =>
      invoke<string>("operator_path_canonical", { path }).catch(() => path);
    void loadOperatorPolicy()
      .then(async (policy) => {
        if (!policy || !live) return;
        const flags = await Promise.all(
          chosen.map((path) => operatorProjectClient(policy, path, canonical)),
        );
        if (!live) return;
        const clientPath = chosen.find((_, index) => flags[index]);
        setClientMixWarning(
          clientPath
            ? chosen.length > 1
              ? `${projectName(clientPath)} is a client project. Mixing it with another project means calls from this client will be refused — give it its own client.`
              : `${projectName(clientPath)} is a client project. Remove it to use Learning.`
            : null,
        );
      })
      .catch(() => {
        if (live) setClientMixWarning(null);
      });
    return () => {
      live = false;
    };
  }, [chosen, learn]);

  const toggleProject = (project: string) =>
    setChosen((current) =>
      current.includes(project)
        ? current.filter((entry) => entry !== project)
        : [...current, project],
    );

  const toggleEnabled = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await invoke("mcp_access_set_enabled", { enabled: !enabled });
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const createClient = async () => {
    setBusy(true);
    setError(undefined);
    try {
      const next = await invoke<CreatedMcpClient>("mcp_client_create", {
        name: name.trim(),
        level,
        learn,
        projects: [...chosen],
      });
      setCreated(next);
      setAdding(false);
      setName("");
      setChosen([]);
      setLevel("read");
      setLearn("off");
      setClientMixWarning(null);
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const revokeClient = async (id: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await invoke("mcp_client_revoke", { id });
      await refresh();
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  };

  const ready =
    name.trim().length > 0 && (chosen.length > 0 || learn !== "off") && !busy;

  return (
    <section
      id="setting-mcp-access"
      data-setting-id="mcp-access"
      className="flex flex-col gap-4 font-sans"
    >
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 flex-1">
          <h2 className="text-sm font-semibold text-content">Outside agents</h2>
          <p className="mt-1 max-w-[62ch] text-xs leading-relaxed text-content/55">
            Let outside agents like Codex CLI or Claude Code reach your MonoCode
            sessions and learning plans over MCP.
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-2.5 pt-0.5">
          <span className="text-xs text-content/65">Allow outside agents</span>
          <button
            type="button"
            role="switch"
            aria-label="Allow outside agents"
            aria-checked={enabled}
            data-mcp-access-switch=""
            disabled={busy}
            onClick={() => void toggleEnabled()}
            className={`relative h-5 w-9 shrink-0 rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-45 ${
              enabled ? "bg-accent" : "bg-content/20"
            }`}
          >
            <span
              className={`absolute top-0.5 size-4 rounded-full bg-white transition-[left] ${
                enabled ? "left-4.5" : "left-0.5"
              }`}
            />
          </button>
        </div>
      </div>

      {created ? (
        <CreatedClientCard created={created} onClose={() => setCreated(null)} />
      ) : null}

      {clients.length > 0 ? (
        <ul className="flex flex-col gap-2" aria-label="Outside agent clients">
          {clients.map((client) => (
            <li
              key={client.id}
              className="flex min-w-0 items-center gap-3 rounded-xl bg-content/[0.04] px-3.5 py-2.5"
            >
              <div className="min-w-0 flex-1">
                <p className="text-[13px] font-medium text-content">
                  {client.name}
                  {client.projects.length > 0 ? (
                    <span
                      className={`ml-2 text-[11px] font-normal ${
                        client.level === "full"
                          ? "text-amber-500"
                          : "text-content/50"
                      }`}
                    >
                      {MCP_LEVELS.find((entry) => entry.id === client.level)?.label}
                    </span>
                  ) : null}
                  {client.learn && client.learn !== "off" ? (
                    <span className="ml-2 text-[11px] font-normal text-content/60">
                      Learning · {LEARNING[client.learn].label}
                    </span>
                  ) : null}
                </p>
                <p
                  className="mt-0.5 truncate text-[11px] text-content/50"
                  title={client.projects.map(prettyCwd).join("\n")}
                >
                  {client.projects.map(projectName).join(", ") || "No projects"}
                </p>
              </div>
              {confirmRevoke === client.id ? (
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => {
                      setConfirmRevoke(null);
                      void revokeClient(client.id);
                    }}
                    className={`h-7 rounded-lg bg-diff-del-fg/15 px-2.5 text-[12px] font-medium text-diff-del-fg hover:bg-diff-del-fg/25 ${PRESS}`}
                  >
                    Confirm revoke
                  </button>
                  <button
                    type="button"
                    onClick={() => setConfirmRevoke(null)}
                    className={`h-7 rounded-lg px-2 text-[12px] text-content/60 hover:bg-content/8 hover:text-content ${PRESS}`}
                  >
                    Cancel
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmRevoke(client.id)}
                  className={`h-7 shrink-0 rounded-lg px-2.5 text-[12px] text-content/60 hover:bg-content/8 hover:text-content ${PRESS}`}
                >
                  Revoke
                </button>
              )}
            </li>
          ))}
        </ul>
      ) : null}

      {adding ? (
        <form
          className="flex flex-col gap-3 rounded-xl bg-content/[0.04] px-3.5 py-3"
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready) return;
            void createClient();
          }}
        >
          <label className="flex flex-col gap-1 text-[12px] text-content/60">
            Name
            <input
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder="Codex on the Mac"
              maxLength={64}
              autoFocus
              className="h-8 rounded-lg bg-content/[0.06] px-2.5 text-[13px] text-content outline-none placeholder:text-content/30 focus-visible:outline-2 focus-visible:outline-accent"
            />
          </label>
          <div
            role="radiogroup"
            aria-label="Access level"
            className="grid grid-cols-1 gap-1.5 sm:grid-cols-3"
          >
            {MCP_LEVELS.map((choice) => (
              <button
                key={choice.id}
                type="button"
                role="radio"
                aria-checked={level === choice.id}
                onClick={() => setLevel(choice.id)}
                className={choiceClass(level === choice.id)}
              >
                <span className="block text-[12px] font-medium text-content">
                  {choice.label}
                </span>
                <span className="mt-0.5 block text-[11px] leading-snug text-content/50">
                  {choice.note}
                </span>
              </button>
            ))}
          </div>
          <div>
            <p className="mb-1.5 text-[12px] text-content/60">Learning</p>
            <div
              role="radiogroup"
              aria-label="Learning"
              className="grid grid-cols-1 gap-1.5 sm:grid-cols-3"
            >
              {(["off", "read", "edit"] as const).map((id) => (
                <button
                  key={id}
                  type="button"
                  role="radio"
                  aria-checked={learn === id}
                  onClick={() => setLearn(id)}
                  className={`${choiceClass(learn === id)} text-[12px] font-medium text-content`}
                >
                  {LEARNING[id].label}
                </button>
              ))}
            </div>
            <p className="mt-1 text-[11px] leading-snug text-content/55">
              {LEARNING[learn].note}
            </p>
          </div>
          <div>
            <p className="mb-1.5 text-[12px] text-content/60">
              Projects it can use{learn !== "off" ? " (optional)" : ""}
            </p>
            {projects.length === 0 ? (
              <p className="text-[12px] text-content/45">
                {learn === "off" ? "Open a project first or turn on Learning." : "No recent projects."}
              </p>
            ) : (
              <div className="flex flex-wrap gap-1.5">
                {projects.map((project) => {
                  const selected = chosen.includes(project);
                  return (
                    <button
                      key={project}
                      type="button"
                      aria-pressed={selected}
                      title={prettyCwd(project)}
                      onClick={() => toggleProject(project)}
                      className={`inline-flex h-6 items-center gap-1 rounded-md px-2 text-[12px] ${PRESS} ${
                        selected
                          ? "bg-accent/15 font-medium text-content"
                          : "bg-content/[0.06] text-content/65 hover:text-content"
                      }`}
                    >
                      {projectName(project)}
                    </button>
                  );
                })}
              </div>
            )}
            {clientMixWarning ? (
              <p
                role="alert"
                data-mcp-client-mix-warning=""
                className="mt-2 text-[12px] text-amber-500"
              >
                {clientMixWarning}
              </p>
            ) : null}
          </div>
          <div className="flex items-center gap-1.5">
            <button
              type="submit"
              disabled={!ready}
              className={`inline-flex h-7 items-center gap-1.5 rounded-lg bg-content px-2.5 text-[12px] font-medium text-background-base hover:bg-content/85 ${PRESS}`}
            >
              {busy ? (
                <Loader className="size-3.5 animate-spin" aria-hidden />
              ) : null}
              Create client
            </button>
            <button
              type="button"
              onClick={() => {
                setAdding(false);
                setName("");
                setChosen([]);
                setLevel("read");
                setLearn("off");
                setClientMixWarning(null);
              }}
              className={`h-7 rounded-lg px-2.5 text-[12px] text-content/60 hover:bg-content/8 hover:text-content ${PRESS}`}
            >
              Cancel
            </button>
          </div>
        </form>
      ) : (
        <button
          type="button"
          onClick={() => setAdding(true)}
          className={`h-7 w-fit rounded-lg bg-content/10 px-2.5 text-[12px] font-medium text-content hover:bg-content/15 ${PRESS}`}
        >
          Add client
        </button>
      )}

      {error ? (
        <p role="alert" className="text-[12px] text-diff-del-fg">
          {error}
        </p>
      ) : null}

      <div>
        <h3 className="text-[13px] font-medium text-content">Recent calls</h3>
        {log.length === 0 ? (
          <p className="mt-1 text-[12px] text-content/45">
            Nothing yet. Every call lands here, without its prompt.
          </p>
        ) : (
          <ol className="mt-1.5 flex max-h-64 flex-col gap-1.5 overflow-y-auto">
            {log.map((entry, index) => {
              const suffix = targetSuffix(entry);
              return (
                <li
                  key={`${entry.at}-${index}`}
                  className="flex min-w-0 items-baseline gap-2 text-[12px]"
                >
                  <span className="w-14 shrink-0 text-[11px] tabular-nums text-content/40">
                    {timeAgo(entry.at, now)}
                  </span>
                  {entry.ok ? (
                    <Check
                      className="size-3 shrink-0 self-center text-diff-add-fg"
                      aria-label="Done"
                    />
                  ) : (
                    <CircleX
                      className="size-3 shrink-0 self-center text-diff-del-fg"
                      aria-label="Refused"
                    />
                  )}
                  <span
                    className="min-w-0 flex-1 truncate text-content/70"
                    title={entry.error ?? entry.target ?? undefined}
                  >
                    <span className="font-medium text-content">
                      {entry.client}
                    </span>{" "}
                    {mcpActionText(entry.action)}
                    {suffix ? (
                      <span className="text-content/45"> {suffix}</span>
                    ) : null}
                    {entry.error ? (
                      <span className="text-diff-del-fg"> {entry.error}</span>
                    ) : null}
                  </span>
                </li>
              );
            })}
          </ol>
        )}
      </div>
    </section>
  );
}

/**
 * Outside agents (Codex CLI, Claude Code) reaching MonoCode through
 * `monocode mcp`. Rust checks the switch, the token and the level before the
 * app sees a call (`mcp_access.rs`); this side checks permissions again.
 * Learning has no project. Each session call is pinned to an allowed project,
 * with slot 8's client walls and the stop ceiling. It runs as a made-up
 * session with id `mcp-<client>`.
 */
import {
  RUNTIME_MODES,
  type RuntimeMode,
} from "../../sessions/model/session";
import {
  operatorProject,
  operatorProjectClient,
  withCanonicalPaths,
  pathKey,
  projectName,
  type OperatorPolicy,
} from "./operatorPolicy";

export type McpLevel = "read" | "supervised" | "full";

export type McpCaller = {
  id: string;
  name: string;
  level: McpLevel;
  learn: "off" | "read" | "edit";
  projects: string[];
};

export const MCP_SOURCE_PREFIX = "mcp-";

const READ_ACTIONS = ["sessions.list", "sessions.read"];
const ACT_ACTIONS = ["sessions.start", "sessions.send", "sessions.stop"];

const LEARN_FIELDS = {
  "learn.status": [],
  "learn.pack.read": ["pack", "cards"],
  "learn.roadmap.save": ["pack", "mode"],
};

export function isLearnAction(
  action: string,
): action is keyof typeof LEARN_FIELDS {
  return Object.prototype.hasOwnProperty.call(LEARN_FIELDS, action);
}

/** requestId travels separately. The Learn action validates the pack itself. */
export function resolveMcpLearnCall(
  caller: McpCaller,
  action: string,
  input: Record<string, unknown>,
): Record<string, unknown> {
  const canRead = caller.learn === "read" &&
    (action === "learn.status" || action === "learn.pack.read");
  if (!isLearnAction(action) || (caller.learn !== "edit" && !canRead))
    throw new Error(`${action} is not allowed for ${caller.name}`);
  const allowed: readonly string[] = LEARN_FIELDS[action];
  for (const key of Object.keys(input)) {
    if (!allowed.includes(key)) throw new Error(`Unknown argument ${key}`);
  }
  return { ...input };
}

/** The fields each outside-agent tool declares; anything else is refused. */
const MCP_FIELDS: Record<string, readonly string[]> = {
  "sessions.list": [],
  "sessions.read": ["sessionId", "before", "limit", "maxChars"],
  "sessions.send": ["sessionId", "prompt"],
  "sessions.start": ["prompt", "harness", "model", "draft"],
  "sessions.stop": ["sessionId"],
};

export const isMcpSource = (id: string) => id.startsWith(MCP_SOURCE_PREFIX);

export function mcpActionAllowed(level: McpLevel, action: string): boolean {
  return (
    READ_ACTIONS.includes(action) ||
    (level !== "read" && ACT_ACTIONS.includes(action))
  );
}

/** Checks the call and pins it to one project on the client's list. */
export function resolveMcpCall(
  caller: McpCaller,
  action: string,
  input: Record<string, unknown>,
): { cwd: string; runtimeMode: RuntimeMode; input: Record<string, unknown> } {
  if (!mcpActionAllowed(caller.level, action))
    throw new Error(`${action} is not allowed for ${caller.name}`);
  const { project, ...rest } = input;
  const allowed = MCP_FIELDS[action] ?? [];
  const extra = Object.keys(rest).find((key) => !allowed.includes(key));
  if (extra) throw new Error(`Unknown argument ${extra}`);
  const names = caller.projects.map(projectName).join(", ");
  if (typeof project !== "string" || !project)
    throw new Error(`Name a project. ${caller.name} can use: ${names}`);
  const byPath = caller.projects.find(
    (path) => pathKey(path) === pathKey(project),
  );
  const byName = caller.projects.filter(
    (path) => projectName(path) === project,
  );
  const cwd = byPath ?? (byName.length === 1 ? byName[0] : undefined);
  if (!cwd)
    throw new Error(`${caller.name} can't use ${project}. It can use: ${names}`);
  return {
    cwd,
    runtimeMode: caller.level === "full" ? "full-access" : "supervised",
    input: rest,
  };
}

/**
 * Slot 8's walls for a caller with no project of its own: its project list is
 * its home. A list that mixes a client project with any other project is
 * refused on every call (so a personal-project caller never reads a client
 * session, and a client caller never leaks out), as is a project whose
 * Operator switch is off. Read fresh on every call. Null means allowed.
 */
export async function mcpWallDenial(
  policy: OperatorPolicy,
  caller: Pick<McpCaller, "projects">,
  cwd: string,
  canonical: (path: string) => Promise<string>,
): Promise<string | null> {
  const expanded = await withCanonicalPaths(policy, canonical).catch(
    () => policy,
  );
  for (const path of [cwd, await canonical(cwd).catch(() => cwd)]) {
    const project = operatorProject(expanded, path);
    if (!project.operator) return `Operator is off in ${project.name}.`;
  }
  const client = await firstClientProject(policy, caller, canonical);
  if (client && caller.projects.length > 1)
    return `${projectName(client)} is a client project, so an outside agent that reaches it can reach nothing else. Give it its own MCP client.`;
  return null;
}

async function firstClientProject(
  policy: OperatorPolicy,
  caller: Pick<McpCaller, "projects">,
  canonical: (path: string) => Promise<string>,
) {
  const clients = await Promise.all(
    caller.projects.map((path) =>
      operatorProjectClient(policy, path, canonical),
    ),
  );
  return caller.projects.find((_, index) => clients[index]);
}

export async function mcpLearnWallDenial(
  policy: OperatorPolicy,
  caller: Pick<McpCaller, "projects">,
  canonical: (path: string) => Promise<string>,
): Promise<string | null> {
  const client = await firstClientProject(policy, caller, canonical);
  return client
    ? `${projectName(client)} is a client project, so this agent cannot use Learning.`
    : null;
}

/** The made-up session an outside agent's call runs as. */
export function mcpSource(
  caller: McpCaller,
  cwd: string,
  runtimeMode: RuntimeMode,
): { id: string; cwd: string; runtimeMode: RuntimeMode } {
  return { id: `${MCP_SOURCE_PREFIX}${caller.id}`, cwd, runtimeMode };
}

/** An outside agent never acts on or starts a session above its own level. */
export function mcpCeiling(
  source: { id: string; runtimeMode: RuntimeMode },
  target: RuntimeMode,
): void {
  if (!isMcpSource(source.id)) return;
  if (RUNTIME_MODES.indexOf(target) > RUNTIME_MODES.indexOf(source.runtimeMode))
    throw new Error(
      `That session runs at ${target}, above this outside agent's ${source.runtimeMode} level`,
    );
}

/** What to paste into the agent's config; the token is only shown once. */
export function mcpConfig(created: {
  token: string;
  command: string;
  endpointFile: string;
}) {
  const env = {
    MONOCODE_MCP_TOKEN: created.token,
    MONOCODE_MCP_ENDPOINT_FILE: created.endpointFile,
  };
  return {
    json: JSON.stringify(
      { mcpServers: { monocode: { command: created.command, args: ["mcp"], env } } },
      null,
      2,
    ),
    toml: [
      "[mcp_servers.monocode]",
      `command = ${JSON.stringify(created.command)}`,
      'args = ["mcp"]',
      `env = { MONOCODE_MCP_TOKEN = ${JSON.stringify(env.MONOCODE_MCP_TOKEN)}, MONOCODE_MCP_ENDPOINT_FILE = ${JSON.stringify(env.MONOCODE_MCP_ENDPOINT_FILE)} }`,
    ].join("\n"),
  };
}

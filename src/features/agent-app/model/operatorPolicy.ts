/**
 * Who may see whom through the Operator CLI (`monocode app`).
 *
 * Shared by the app's dispatcher and the background engine, so it imports
 * nothing from React, Tauri or the DOM. The policy is a JSON file kept by
 * Rust (`operator_policy.rs`); both sides read the same file.
 *
 * Rules:
 * - Sessions in the same project always reach each other.
 * - A client project is walled off: its sessions reach only their own
 *   project, and no other project's session reaches into it.
 * - A project with Operator switched off is walled off the same way. A desktop
 *   session can still report its own model runs without project access.
 * - Personal projects reach each other.
 */
import {
  parseModelRoleTable,
  type ModelRoleTable,
} from "../../orchestration/model/modelRoles";
import { parseRoutingSettings, type RoutingSettings } from "../../orchestration/model/routingPolicy";
import {
  isEqualOrInside,
  pathKey,
  projectName,
} from "../../../shared/lib/paths";

export const OPERATOR_POLICY_VERSION = 1;

export type OperatorProjectRule = {
  /** Overrides the client-folder default when set. */
  client?: boolean;
  /** false switches Operator off for this project. Default on. */
  operator?: boolean;
  /** Shell command that decides a worker task is done, run in its checkout. */
  verifyCommand?: string;
  /** Slot 8b: per-role lists for this project; a role set here replaces the global one. */
  models?: ModelRoleTable;
};

export type OperatorPolicy = {
  version: typeof OPERATOR_POLICY_VERSION;
  /** Projects inside these folders are client projects unless a rule says otherwise. */
  clientFolders: string[];
  /** Keyed by `pathKey(projectPath)`. */
  projects: Record<string, OperatorProjectRule>;
  /** Slot 8b: Settings → Models and roles, the global lists. */
  models?: ModelRoleTable;
  routing?: RoutingSettings;
};

export type OperatorProject = {
  path: string;
  name: string;
  client: boolean;
  operator: boolean;
  verifyCommand?: string;
};

export type OperatorDenialCode =
  "source-client" | "target-client" | "source-off" | "target-off";

export type OperatorDenial = {
  code: OperatorDenialCode;
  /** Shown to the agent as the error text. Names the project, never its path. */
  message: string;
};

export const EMPTY_OPERATOR_POLICY: OperatorPolicy = {
  version: OPERATOR_POLICY_VERSION,
  clientFolders: [],
  projects: {},
};

/**
 * Checks a stored policy. Missing fields fall back to the empty policy; a
 * wrong type or an unknown version throws with a reason (never silently
 * empties a policy that walls client projects off).
 */
export function parseOperatorPolicy(raw: unknown): OperatorPolicy {
  const malformed = (what: string): never => {
    throw new Error(`Operator policy is malformed: ${what}`);
  };
  if (raw == null) {
    return {
      version: OPERATOR_POLICY_VERSION,
      clientFolders: [],
      projects: {},
    };
  }
  if (!isObject(raw)) {
    return malformed("expected an object");
  }
  if (raw.version !== undefined && raw.version !== OPERATOR_POLICY_VERSION) {
    return malformed("version must be 1");
  }
  const clientFolders =
    raw.clientFolders === undefined ? [] : raw.clientFolders;
  if (
    !Array.isArray(clientFolders) ||
    clientFolders.some((path) => typeof path !== "string")
  ) {
    return malformed("clientFolders must be an array of strings");
  }
  const projects = raw.projects === undefined ? {} : raw.projects;
  if (!isObject(projects)) {
    return malformed("projects must be an object of objects");
  }
  const rules = Object.entries(projects).map(([path, value]) => {
    if (!isObject(value)) {
      return malformed(`projects[${path}] must be an object`);
    }
    const rule: OperatorProjectRule = {};
    for (const field of ["client", "operator"] as const) {
      if (value[field] !== undefined) {
        if (typeof value[field] !== "boolean") {
          return malformed(`projects[${path}].${field} must be a boolean`);
        }
        rule[field] = value[field];
      }
    }
    if (value.verifyCommand !== undefined) {
      if (typeof value.verifyCommand !== "string") {
        return malformed(`projects[${path}].verifyCommand must be a string`);
      }
      const command = value.verifyCommand.trim();
      if (command.length > 2000) {
        return malformed(
          `projects[${path}].verifyCommand exceeds 2000 characters`,
        );
      }
      if (command) {
        rule.verifyCommand = command;
      }
    }
    // Lenient: a bad row is dropped, never the whole policy.
    if (value.models !== undefined) {
      const models = parseModelRoleTable(value.models);
      if (Object.keys(models).length) {
        rule.models = models;
      }
    }
    return [pathKey(path), rule];
  });
  const models =
    raw.models === undefined ? undefined : parseModelRoleTable(raw.models);
  return {
    version: OPERATOR_POLICY_VERSION,
    clientFolders: [...clientFolders],
    projects: Object.fromEntries(rules),
    ...(models && Object.keys(models).length ? { models } : {}),
    ...(raw.routing !== undefined ? { routing: parseRoutingSettings(raw.routing) } : {}),
  };
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The rule for a path. An exact key wins; otherwise a key that differs only
 * in letter case applies, because macOS and Windows folders ignore case and
 * an agent could otherwise dodge a rule by retyping the path.
 */
function ruleFor(policy: OperatorPolicy, path: string): OperatorProjectRule {
  const key = pathKey(path);
  const exact = policy.projects[key];
  if (exact) {
    return exact;
  }
  const folded = key.toLowerCase();
  for (const [other, rule] of Object.entries(policy.projects)) {
    if (other.toLowerCase() === folded) {
      return rule;
    }
  }
  return {};
}

/** Rust's `policy_key`: Windows device prefixes (`//?/`, `//?/UNC/`) are dropped. */
function verifyKey(path: string): string {
  const windows =
    /^[A-Za-z]:[\\/]/.test(path) ||
    path.startsWith("\\\\") ||
    path.startsWith("//");
  let key = windows ? path.replace(/\\/g, "/") : path;
  if (/^\/\/\?\/unc\//i.test(key)) {
    key = `//${key.slice(8)}`;
  } else if (/^\/\/\?\/[A-Za-z]:\//.test(key)) {
    key = key.slice(4);
  }
  key = key.replace(/\/+$/, "") || "/";
  return windows || /^[A-Za-z]:$/.test(key) ? key.toLowerCase() : key;
}

/**
 * The verify command Rust runs for a project: the rule at the path itself wins,
 * even without a command, and a rule at its real location applies only when
 * there is none. Keys are tried in Rust's sorted order.
 */
export async function operatorVerifyCommand(
  policy: OperatorPolicy,
  project: string,
  canonical: (path: string) => string | Promise<string>,
): Promise<string | undefined> {
  const keys = Object.keys(policy.projects).sort();
  const key = verifyKey(project);
  const own =
    keys.find((path) => verifyKey(path) === key) ??
    keys.find((path) => verifyKey(path).toLowerCase() === key.toLowerCase());
  if (own !== undefined) {
    return policy.projects[own].verifyCommand;
  }
  const real = async (path: string) => {
    try {
      return verifyKey(await canonical(path)).toLowerCase();
    } catch {
      return verifyKey(path).toLowerCase();
    }
  };
  const target = await real(project);
  for (const path of keys) {
    if ((await real(path)) === target) {
      return policy.projects[path].verifyCommand;
    }
  }
  return undefined;
}

/** The effective settings for one project path. */
export function operatorProject(
  policy: OperatorPolicy,
  path: string,
): OperatorProject {
  const rule = ruleFor(policy, path);
  return {
    path,
    name: projectName(path),
    client:
      rule.client ??
      policy.clientFolders.some((folder) =>
        isEqualOrInside(path.toLowerCase(), folder.toLowerCase()),
      ),
    operator: rule.operator ?? true,
    ...(rule.verifyCommand ? { verifyCommand: rule.verifyCommand } : {}),
  };
}

/** Slot 8b: the global and this project's role lists, as stored. */
export function operatorModelRoles(
  policy: OperatorPolicy,
  path: string,
): { global?: ModelRoleTable; project?: ModelRoleTable } {
  return { global: policy.models, project: ruleFor(policy, path).models };
}

/** null when a session in `sourcePath` may reach a session in `targetPath`. */
export function operatorReach(
  policy: OperatorPolicy,
  sourcePath: string,
  targetPath: string,
): OperatorDenial | null {
  if (pathKey(sourcePath) === pathKey(targetPath)) {
    return null;
  }
  const source = operatorProject(policy, sourcePath);
  const target = operatorProject(policy, targetPath);
  if (!source.operator) {
    return {
      code: "source-off",
      message: `Operator is off in ${source.name}.`,
    };
  }
  if (source.client) {
    return {
      code: "source-client",
      message: `${source.name} is a client project, so this session can only reach sessions in ${source.name}.`,
    };
  }
  if (!target.operator) {
    return {
      code: "target-off",
      message: `Operator is off in ${target.name}.`,
    };
  }
  if (target.client) {
    return {
      code: "target-client",
      message: `That session is in a client project (${target.name}), which other projects cannot reach.`,
    };
  }
  return null;
}

/** The projects (from `known`) a session in `sourcePath` may reach, own first. */
export function reachableProjects(
  policy: OperatorPolicy,
  sourcePath: string,
  known: readonly string[],
): OperatorProject[] {
  const seen = new Set<string>();
  const projects: OperatorProject[] = [];
  for (const path of [sourcePath, ...known]) {
    const key = pathKey(path);
    if (!seen.has(key) && !operatorReach(policy, sourcePath, path)) {
      seen.add(key);
      projects.push(operatorProject(policy, path));
    }
  }
  return projects;
}

/**
 * The policy with each client folder and project key also listed at its real
 * location (symlinks resolved), so `/tmp/x` and `/private/tmp/x` get the same
 * rule. Original entries are kept and win over a resolved twin.
 */
export async function withCanonicalPaths(
  policy: OperatorPolicy,
  canonical: (path: string) => Promise<string>,
): Promise<OperatorPolicy> {
  if (CANONICAL.has(policy)) {
    return policy;
  }
  const resolve = (path: string) => canonical(path).catch(() => path);
  const keys = Object.keys(policy.projects);
  const [folders, resolvedKeys] = await Promise.all([
    Promise.all(policy.clientFolders.map(resolve)),
    Promise.all(keys.map(resolve)),
  ]);
  return expandedPolicy(policy, keys, folders, resolvedKeys);
}

/** Synchronous counterpart for host decisions made during turn settlement. */
export function withCanonicalPathsSync(
  policy: OperatorPolicy,
  canonical: (path: string) => string,
): OperatorPolicy {
  const keys = Object.keys(policy.projects);
  return expandedPolicy(
    policy,
    keys,
    policy.clientFolders.map((path) => canonical(path)),
    keys.map((path) => canonical(path)),
  );
}

function expandedPolicy(
  policy: OperatorPolicy,
  keys: string[],
  folders: string[],
  resolvedKeys: string[],
): OperatorPolicy {
  const clientFolders = [...policy.clientFolders];
  for (const folder of folders) {
    if (!clientFolders.some((known) => pathKey(known) === pathKey(folder))) {
      clientFolders.push(folder);
    }
  }
  const projects = { ...policy.projects };
  resolvedKeys.forEach((path, index) => {
    const key = pathKey(path);
    if (!(key in projects)) {
      projects[key] = policy.projects[keys[index]];
    }
  });
  const result = { ...policy, clientFolders, projects };
  CANONICAL.add(result);
  return result;
}

/** Policies already expanded by `withCanonicalPaths`. */
const CANONICAL = new WeakSet<OperatorPolicy>();

/** Either the project or its linked checkout can be in a client folder. */
export function operatorWorkspaceClient(
  policy: OperatorPolicy,
  cwd: string,
  checkout?: string,
): boolean {
  return operatorProject(policy, cwd).client ||
    (!!checkout && checkout !== cwd && operatorProject(policy, checkout).client);
}

/**
 * Is this a client project, by the path as written or at its real location?
 * Walls resolve real paths, so `/tmp/x` and `/private/tmp/x` get one answer.
 * An unresolved project alone falls back to the path as written. When
 * checking a linked checkout, require resolution of both paths.
 */
export async function operatorProjectClient(
  policy: OperatorPolicy,
  path: string,
  canonical: (path: string) => Promise<string>,
  checkout?: string,
): Promise<boolean> {
  if (operatorWorkspaceClient(policy, path, checkout)) {
    return true;
  }
  try {
    const [expanded, real, worktree] = await Promise.all([
      withCanonicalPaths(policy, canonical),
      canonical(path),
      checkout && checkout !== path ? canonical(checkout) : undefined,
    ]);
    return operatorWorkspaceClient(expanded, real, worktree);
  } catch {
    // An unresolved linked checkout must not unlock outside providers.
    return !!checkout && checkout !== path;
  }
}

/** `operatorProjectClient` for the engine, where the real path is a sync lookup. */
export function operatorProjectClientSync(
  policy: OperatorPolicy,
  path: string,
  canonical: (path: string) => string,
): boolean {
  if (operatorProject(policy, path).client) {
    return true;
  }
  try {
    return operatorProject(withCanonicalPathsSync(policy, canonical), canonical(path)).client;
  } catch {
    return false;
  }
}

/** A copy of the policy with one project's rule changed; `undefined` clears a field. */
export function withProjectRule(
  policy: OperatorPolicy,
  path: string,
  change: Partial<OperatorProjectRule>,
): OperatorPolicy {
  const key = pathKey(path);
  const rule = Object.fromEntries(
    Object.entries({ ...policy.projects[key], ...change }).filter(
      ([, value]) => value !== undefined,
    ),
  );
  const projects = { ...policy.projects };
  if (Object.keys(rule).length) {
    projects[key] = rule;
  } else {
    delete projects[key];
  }
  return { ...policy, projects };
}

// Re-exported so callers and tests use the same path comparison.
export { isEqualOrInside, pathKey, projectName };

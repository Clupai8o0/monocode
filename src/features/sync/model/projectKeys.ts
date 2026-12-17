import { pathKey, slash } from "../../../shared/lib/paths";
import { isLocalProject } from "../../projects/model/recents";

export function isClientPath(path: string): boolean {
  const parts: string[] = [];
  for (const part of path.replace(/\\/g, "/").split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part && part !== ".") {
      parts.push(part);
    }
  }
  return /(?:^|\/)documents\/projects\/upwork(?:\/|$)/i.test(parts.join("/"));
}

export function portablePath(path: string): boolean {
  return isLocalProject(path) && !isClientPath(path);
}

export function validProjectKey(key: string): boolean {
  if (isClientPath(key)) return false;
  return /^name:[^/\\\x00-\x1f]+$/.test(key) ||
    /^[a-z0-9._-]+(?::\d+)?\/[^/@?#\\\s]+(?:\/[^/@?#\\\s]+)*$/.test(key);
}

/** Only export a network host and repo path, never a raw git remote. */
export function projectKey(path: string, origin: string | null): string {
  const raw = origin?.trim() ?? "";
  const fallback = "name:" + slash(path).replace(/\/+$/, "").split("/").pop();
  if (!raw || /^(?:file:|[a-z]:[\\/])/i.test(raw) || raw.includes("\n")) return fallback;
  const scp = raw.includes("://") ? null : raw.match(/^(?:[^@/:\s]+@)?([\w.-]+):\/?(.+)$/);
  try {
    const url = new URL(scp ? "ssh://" + scp[1] + "/" + scp[2] : raw);
    if (!["http:", "https:", "ssh:", "git:"].includes(url.protocol)) return fallback;
    const host = url.hostname.toLowerCase();
    const port = url.port && !(url.protocol === "ssh:" && url.port === "22") ? ":" + url.port : "";
    const repo = url.pathname.replace(/^\/+|\/+$/g, "").replace(/\.git$/i, "");
    const key = host + port + "/" + repo;
    return validProjectKey(key) ? key : fallback;
  } catch {
    return fallback;
  }
}

export function projectIndex(origins: Record<string, string | null>, clients: Record<string, string> = {}) {
  const keys = new Map<string, string>();
  const paths = new Map<string, string[]>();
  const aliases = new Set(Object.keys(clients).map(pathKey));
  const client = (path: string) => isClientPath(path) || aliases.has(pathKey(path));
  for (const [path, origin] of Object.entries(origins)) {
    if (!isLocalProject(path) || client(path) || keys.has(pathKey(path))) continue;
    const key = projectKey(path, origin);
    if (!validProjectKey(key)) continue;
    keys.set(pathKey(path), key);
    paths.set(key, [...(paths.get(key) ?? []), path]);
  }
  return { keys, paths, client };
}

export type ProjectIndex = ReturnType<typeof projectIndex>;

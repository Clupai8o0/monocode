import type { HarnessEvent } from "../../../integrations/harness";
import type { LinkedWorkItem } from "../../sessions/model/session";
import { parseGithubWorkItemUrl } from "../../sessions/model/sessionWorkItem";

/** The PR a finished shell command opened, or null. */
export function openedPr(
  command: string | undefined,
  output: string | undefined,
): LinkedWorkItem | null {
  if (!command || !output) {
    return null;
  }
  if (!commandOpensPullRequest(command)) {
    return null;
  }
  return lastOpenedPullRequest(output);
}

/** True when this chat should take the PR a command just opened. */
export function shouldAutoLink(
  current: LinkedWorkItem | undefined,
  opened: LinkedWorkItem | null,
): boolean {
  if (current) {
    return false;
  }
  if (!opened || opened.kind !== "pr") {
    return false;
  }
  return true;
}

/**
 * The PR to attach after this tool event, or null.
 * The command is the shell preview title, or the tool title when that is absent.
 * The output is the tool detail. Only a finished call with no existing link counts.
 */
export function pullRequestToAutoLink(
  event: HarnessEvent,
  current: LinkedWorkItem | undefined,
): LinkedWorkItem | null {
  if (event.type !== "tool.updated") {
    return null;
  }
  if (event.status !== "completed" && event.status !== "success") {
    return null;
  }
  const fromPreview = openedPr(event.preview?.title, event.detail);
  const opened =
    fromPreview ??
    (event.title && event.title !== event.preview?.title
      ? openedPr(event.title, event.detail)
      : null);
  if (!opened || !shouldAutoLink(current, opened)) {
    return null;
  }
  return opened;
}

function commandOpensPullRequest(command: string): boolean {
  for (const part of splitShellParts(command)) {
    if (partOpensPullRequest(part)) {
      return true;
    }
  }
  return false;
}

function splitShellParts(command: string): string[] {
  const parts: string[] = [];
  let current = "";
  let quote: "'" | "\"" | null = null;
  for (let index = 0; index < command.length; index += 1) {
    const ch = command[index] ?? "";
    if (quote) {
      current += ch;
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      current += ch;
      continue;
    }
    const next = command[index + 1];
    const doubleBar = ch === "|" && next === "|";
    const doubleAmp = ch === "&" && next === "&";
    if (ch === "\n" || ch === ";" || ch === "|" || doubleAmp) {
      parts.push(current);
      current = "";
      if (doubleBar || doubleAmp) {
        index += 1;
      }
      continue;
    }
    current += ch;
  }
  parts.push(current);
  return parts;
}

function partOpensPullRequest(part: string): boolean {
  const tokens = withoutQuotes(part)
    .split(/\s+/)
    .filter((token) => token.length > 0);
  let index = 0;
  while (index < tokens.length && isAssignment(tokens[index] ?? "")) {
    index += 1;
  }
  const command = tokens[index];
  const sub = tokens[index + 1];
  const action = tokens[index + 2];
  if (!command || !sub || !action) {
    return false;
  }
  if (commandName(command) === "cd") {
    return false;
  }
  if (commandName(command) !== "gh" || commandName(sub) !== "pr") {
    return false;
  }
  const verb = commandName(action);
  if (verb !== "create" && verb !== "new") {
    return false;
  }
  for (const token of tokens.slice(index + 3)) {
    if (blocksCreate(token)) {
      return false;
    }
  }
  return true;
}

function withoutQuotes(part: string): string {
  let out = "";
  let quote: "'" | "\"" | null = null;
  for (const ch of part) {
    if (quote) {
      if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === "'" || ch === "\"") {
      quote = ch;
      continue;
    }
    out += ch;
  }
  return out;
}

function isAssignment(token: string): boolean {
  return /^[A-Za-z_][A-Za-z0-9_]*=/.test(token);
}

function commandName(token: string): string {
  const base = token.split(/[/\\]/).pop() ?? token;
  if (base.toLowerCase() === "gh.exe") {
    return "gh";
  }
  return base.toLowerCase();
}

function blocksCreate(token: string): boolean {
  if (
    token === "-h" ||
    token === "--help" ||
    token === "--dry-run" ||
    token === "--web"
  ) {
    return true;
  }
  if (
    token.startsWith("--help=") ||
    token.startsWith("--dry-run=") ||
    token.startsWith("--web=")
  ) {
    return true;
  }
  return false;
}

function lastOpenedPullRequest(output: string): LinkedWorkItem | null {
  let rest = output;
  let last: LinkedWorkItem | null = null;
  while (rest.length > 0) {
    const found = parseGithubWorkItemUrl(rest);
    if (!found) {
      break;
    }
    const needle = `/${found.kind === "pr" ? "pull" : "issues"}/${found.number}`;
    const at = rest.toLowerCase().indexOf(needle);
    if (at < 0) {
      break;
    }
    rest = rest.slice(at + needle.length);
    if (found.kind === "pr") {
      last = found;
    }
  }
  return last;
}

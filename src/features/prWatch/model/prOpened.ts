import type { HarnessEvent } from "../../../integrations/harness";
import { unwrapShellCommand } from "../../../integrations/harness/core/shellIntent";
import type { LinkedWorkItem } from "../../sessions/model/session";
import { parseGithubWorkItemUrl } from "../../sessions/model/sessionWorkItem";
import { shellCommands } from "./shellScript";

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
  return onlyOpenedPullRequest(output);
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

/**
 * True when the script ran `gh pr create` once, with its output shown, and no
 * other gh command whose output could be taken for the create's.
 */
function commandOpensPullRequest(command: string): boolean {
  const commands = shellCommands(unwrapShellCommand(command));
  if (!commands) {
    return false;
  }
  let creates = 0;
  for (const { words, captured, redirected } of commands) {
    const args = ghArgs(words);
    if (!args) {
      if (mayRunGh(words)) {
        return false;
      }
      continue;
    }
    if (args[0] === "auth" || args[0] === "--version") {
      continue;
    }
    if (!isCreate(args) || captured || redirected) {
      return false;
    }
    creates += 1;
  }
  return creates === 1;
}

/** Words that come before a command without changing which program runs. */
const LEADING = new Set(["{", "}", "!", "if", "then", "else", "elif", "do", "while", "until", "time"]);
const PREFIXES = new Set(["command", "env", "sudo", "exec", "nohup", "noglob"]);

/** What gh was given, without its repo flag, or null when the command is not gh. */
function ghArgs(words: string[]): string[] | null {
  let index = 0;
  for (;;) {
    const word = words[index];
    if (word === undefined) {
      return null;
    }
    if (LEADING.has(word) || isAssignment(word)) {
      index += 1;
      continue;
    }
    if (PREFIXES.has(commandName(word))) {
      index += 1;
      // A flag changes what the prefix does: `command -v gh` only looks gh up.
      if (words[index]?.startsWith("-")) {
        return null;
      }
      continue;
    }
    break;
  }
  if (commandName(words[index] ?? "") !== "gh") {
    return null;
  }
  const rest: string[] = [];
  const args = words.slice(index + 1);
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at] ?? "";
    if (arg === "-R" || arg === "--repo") {
      at += 1;
      continue;
    }
    if (arg.startsWith("--repo=") || (arg.startsWith("-R") && arg.length > 2)) {
      continue;
    }
    rest.push(arg);
  }
  return rest;
}

function isCreate(args: string[]): boolean {
  if (args[0] !== "pr") {
    return false;
  }
  if (args[1] !== "create" && args[1] !== "new") {
    return false;
  }
  return !args.slice(2).some(blocksCreate);
}

/** True when gh is run behind something this reader does not follow, such as `timeout 30 gh ...`. */
function mayRunGh(words: string[]): boolean {
  return words.some((word, index) => {
    const next = words[index + 1];
    return commandName(word) === "gh" && next !== undefined && !next.startsWith("-");
  });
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
  if (token === "--help" || token === "--dry-run" || token === "--web") {
    return true;
  }
  if (
    token.startsWith("--help=") ||
    token.startsWith("--dry-run=") ||
    token.startsWith("--web=")
  ) {
    return true;
  }
  // Short flags, alone or in a cluster: -h is help, -w opens the browser.
  return /^-[A-Za-z]*[hw]/.test(token);
}

/** The one pull request the output names. Two different ones give null. */
function onlyOpenedPullRequest(output: string): LinkedWorkItem | null {
  let rest = output;
  let only: LinkedWorkItem | null = null;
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
    if (found.kind !== "pr") {
      continue;
    }
    if (
      only &&
      (only.number !== found.number ||
        only.repo.toLowerCase() !== found.repo.toLowerCase())
    ) {
      return null;
    }
    only = only ?? found;
  }
  return only;
}

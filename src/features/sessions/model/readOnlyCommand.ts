/**
 * Whether a shell command line only looks at things. Used for a plan turn of
 * a session whose every command is sent to the app: looking is allowed, the
 * rest is refused. It errs towards "no": anything it does not recognise, any
 * substitution and any write to a file count as not read-only.
 */

const READERS = new Set([
  "ls", "cat", "head", "tail", "wc", "pwd", "echo", "printf", "grep", "egrep",
  "fgrep", "rg", "fd", "tree", "stat", "file", "du", "df", "which", "type",
  "whoami", "date", "uname", "printenv", "sort", "uniq", "cut", "tr", "jq",
  "diff", "cmp", "basename", "dirname", "realpath", "readlink", "test", "[",
  "true", "false", "cd", "nl", "column", "hostname", "id", "sw_vers",
]);

const GIT_READERS = new Set([
  "status", "log", "diff", "show", "rev-parse", "ls-files", "blame",
  "describe", "shortlog", "merge-base", "cat-file", "ls-tree", "for-each-ref",
  "rev-list", "grep", "name-rev", "show-ref", "count-objects",
]);

const FIND_WRITERS = /^-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls|fprint0)$/;

/** Splits into pipeline stages of words, or `null` when it cannot be sure. */
function stages(command: string): string[][] | null {
  const out: string[][] = [[]];
  let word = "";
  let started = false;
  let quote: '"' | "'" | null = null;
  const end = () => {
    if (started) out[out.length - 1].push(word);
    word = "";
    started = false;
  };
  for (let i = 0; i < command.length; i++) {
    const ch = command[i];
    if (quote === "'") {
      if (ch === "'") quote = null;
      else word += ch;
      continue;
    }
    if (ch === "`" || (ch === "$" && command[i + 1] === "(")) return null;
    if (quote === '"') {
      if (ch === '"') quote = null;
      else if (ch === "\\" && i + 1 < command.length) word += command[++i];
      else word += ch;
      continue;
    }
    if (ch === "'" || ch === '"') {
      // `$'...'` has its own escapes; not worth reading here.
      if (ch === "'" && command[i - 1] === "$") return null;
      quote = ch;
      started = true;
      continue;
    }
    if (ch === "\\") {
      if (i + 1 >= command.length) return null;
      word += command[++i];
      started = true;
      continue;
    }
    if (ch === "\n" || ch === ";" || ch === "|" || ch === "&") {
      if (ch === "&" && command[i - 1] === ">") return null;
      end();
      if (ch === "|" && command[i + 1] === "&") i++;
      else if (ch === command[i + 1] && ch !== ";" && ch !== "\n") i++;
      else if (ch === "&") return null;
      out.push([]);
      continue;
    }
    if (ch === ">" || ch === "<") {
      // Only the two harmless forms: `2>/dev/null` and `2>&1`.
      const rest = command.slice(i);
      const safe = /^>\s*\/dev\/null(?=\s|$|[;|&])/.exec(rest) ?? /^>&1(?=\s|$|[;|&])/.exec(rest);
      if (!safe) return null;
      if (started && !/^[012]$/.test(word)) return null;
      word = "";
      started = false;
      i += safe[0].length - 1;
      continue;
    }
    if (ch === "(" || ch === ")" || ch === "{" || ch === "}") return null;
    if (ch === " " || ch === "\t") {
      end();
      continue;
    }
    word += ch;
    started = true;
  }
  if (quote) return null;
  end();
  return out.filter((stage) => stage.length > 0);
}

function readOnlyGit(words: string[]): boolean {
  let i = 1;
  while (i < words.length && words[i].startsWith("-")) {
    // `-C dir` and `-c key=value` take a value; a config value can run code.
    if (words[i] === "-c" || words[i].startsWith("--exec-path")) return false;
    i += words[i] === "-C" ? 2 : 1;
  }
  const sub = words[i];
  const rest = words.slice(i + 1);
  if (sub === undefined) return false;
  if (rest.some((arg) => arg === "--output" || arg.startsWith("--output=") || arg === "-o")) {
    return false;
  }
  if (GIT_READERS.has(sub)) return true;
  if (sub === "branch") {
    return rest.every((arg) => /^(-a|-r|-v|-vv|--all|--remotes|--list|--show-current|--verbose)$/.test(arg));
  }
  if (sub === "remote") return rest.length === 0 || (rest.length === 1 && rest[0] === "-v");
  if (sub === "tag") return rest.length === 0 || rest[0] === "-l" || rest[0] === "--list";
  if (sub === "stash") return rest[0] === "list" || rest[0] === "show";
  if (sub === "worktree") return rest[0] === "list";
  if (sub === "config") return rest[0] === "--get" || rest[0] === "--list" || rest[0] === "-l";
  if (sub === "reflog") return rest.length === 0 || rest[0] === "show";
  return false;
}

function readOnlyStage(words: string[]): boolean {
  const name = words[0];
  if (name.includes("=")) return false;
  if (name === "git") return readOnlyGit(words);
  if (name === "find") return !words.some((arg) => FIND_WRITERS.test(arg));
  if (name === "sed") {
    return words.includes("-n") && !words.some((arg) => /^(-i|--in-place)/.test(arg) || /(^|[;\s}])w\s/.test(arg));
  }
  if (name === "sort") return !words.some((arg) => arg === "-o" || arg.startsWith("--output"));
  if (name === "fd") return !words.some((arg) => /^(-x|-X|--exec|--exec-batch)$/.test(arg));
  if (name === "rg") return !words.some((arg) => arg.startsWith("--pre"));
  if (name === "date") return words.slice(1).every((arg) => arg.startsWith("+") || arg.startsWith("-"));
  if (name === "hostname") return words.length === 1;
  if (name === "tree") return !words.includes("-o");
  if (name === "file") return !words.some((arg) => arg === "-C" || arg === "--compile");
  // `uniq in out` writes its second file.
  if (name === "uniq") return words.slice(1).filter((arg) => !arg.startsWith("-")).length < 2;
  return READERS.has(name);
}

export function readOnlyCommand(command: unknown): boolean {
  if (typeof command !== "string" || !command.trim() || command.length > 4000) {
    return false;
  }
  const parsed = stages(command);
  return !!parsed && parsed.length > 0 && parsed.every(readOnlyStage);
}

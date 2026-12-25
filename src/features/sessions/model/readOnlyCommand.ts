/**
 * Whether a shell command line only looks at things. Used for a plan turn of
 * a session whose every command is sent to the app: looking is allowed, the
 * rest is refused. It errs towards "no": anything it does not recognise, any
 * substitution and any write to a file count as not read-only.
 */

const READERS = new Set([
  "ls", "cat", "head", "tail", "wc", "pwd", "echo", "grep", "egrep",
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
    // Outside single quotes the shell rewrites these before the command
    // sees them (a variable can hold an option, a backslash can join two
    // lines), so what is written here is not what would run.
    if (quote === '"') {
      const next = command[i + 1];
      if (ch === '"') {
        quote = null;
      } else if (ch === "\\") {
        // Inside double quotes a backslash only escapes these; before
        // anything else it is an ordinary character (`"foo\|bar"`).
        if (next === undefined || next === "\n") return null;
        if (next === "$" || next === "`" || next === '"' || next === "\\") {
          word += next;
          i++;
        } else {
          word += ch;
        }
      } else if (ch === "$") {
        // A `$` that cannot start a variable is an ordinary character, as
        // at the end of a search pattern (`"foo$"`).
        if (next === undefined || !'" |).,:/]'.includes(next)) return null;
        word += ch;
      } else if (ch === "`") {
        return null;
      } else {
        word += ch;
      }
      continue;
    }
    if (ch === "`" || ch === "$" || ch === "\\") return null;
    if (ch === "'" || ch === '"') {
      quote = ch;
      started = true;
      continue;
    }
    // A comment runs to the end of the line whatever quotes it holds.
    if (ch === "#" && !started) return null;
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
    // Only the options known to be harmless: a config value (`-c`,
    // `--config-env`) or another program folder can run code.
    if (!/^(-C|-P|--no-pager|--no-optional-locks|--literal-pathspecs)$/.test(words[i])) {
      return false;
    }
    i += words[i] === "-C" ? 2 : 1;
  }
  const sub = words[i];
  const rest = words.slice(i + 1);
  if (sub === undefined) return false;
  // Options that write a file or run a program. Git takes any unique start
  // of a long option, so these match by their first letters.
  if (rest.some((arg) => arg === "-o" || /^--(o$|ou|op|e$|ex$|ext|exe|textc)/.test(arg))) {
    return false;
  }
  // `git grep -O` opens matches in a program of the caller's choosing.
  if (sub === "grep" && rest.some((arg) => /^-[^-]*O/.test(arg))) return false;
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
  // Only the plain "print these lines" form: `sed -n 1,40p file`.
  if (name === "sed") {
    return (
      words[1] === "-n" &&
      /^(\d+|\$)(,(\d+|\$))?p$/.test(words[2] ?? "") &&
      words.slice(3).every((arg) => !arg.startsWith("-"))
    );
  }
  if (name === "sort") {
    return words
      .slice(1)
      .every((arg) => !arg.startsWith("-") || /^-([bdfghinrRuVMzs]+|k[\w.,]+|t.)$/.test(arg));
  }
  if (name === "fd") {
    return !words.some((arg) => /^-[^-]*[xX]/.test(arg) || /^--(e|ex|exe.*)$/.test(arg));
  }
  if (name === "rg") {
    return !words.some((arg) => arg.startsWith("--pre") || arg.startsWith("--hostname-bin"));
  }
  if (name === "date") return words.slice(1).every((arg) => arg.startsWith("+") || arg === "-u");
  if (name === "hostname") return words.length === 1;
  if (name === "tree") {
    return !words.some((arg) => /^-[^-]*o/.test(arg) || arg.startsWith("--o"));
  }
  if (name === "file") return !words.some((arg) => /^-[^-]*C/.test(arg) || arg.startsWith("--c"));
  // `uniq in out` writes its second file, and `-` can stand for the first.
  if (name === "uniq") {
    const rest = words.slice(1);
    return (
      rest.every((arg) => !arg.startsWith("-") || /^-[cdiu]+$/.test(arg)) &&
      rest.filter((arg) => !arg.startsWith("-")).length < 2
    );
  }
  return READERS.has(name);
}

export function readOnlyCommand(command: unknown): boolean {
  if (typeof command !== "string" || !command.trim() || command.length > 4000) {
    return false;
  }
  const parsed = stages(command);
  return !!parsed && parsed.length > 0 && parsed.every(readOnlyStage);
}

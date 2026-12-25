/**
 * Shell commands a Mono with full access still asks about first: the ones
 * that cannot be undone and can do real harm (deleting folders, throwing away
 * git work, rewriting what is on a remote, dropping data, destroying cloud
 * resources, publishing a package, running as root).
 *
 * A guard, not a sandbox: it reads the command line, so a script that
 * deletes things from inside Python is not seen. Pure.
 */

/** Why the command needs a yes, in plain words; `null` when it can just run. */
export function dangerousCommand(command: unknown): string | null {
  const text = commandText(command);
  if (!text) return null;
  for (const argv of simpleCommands(text, 0)) {
    const reason = dangerousArgv(argv);
    if (reason) return reason;
  }
  return null;
}

function commandText(command: unknown): string {
  if (typeof command === "string") return command;
  if (Array.isArray(command)) {
    const parts = command.filter((part): part is string => typeof part === "string");
    // `["bash", "-lc", "script"]` already reads as one command line.
    return parts.map((part) => (/[\s;&|]/.test(part) ? quote(part) : part)).join(" ");
  }
  return "";
}

function quote(part: string): string {
  return `'${part.replace(/'/g, `'\\''`)}'`;
}

type Token = { text: string; quoted: boolean };

const MAX_DEPTH = 4;

/**
 * Every simple command in the line, as its words: split on `;`, `&&`, `||`,
 * `|`, `&` and newlines outside quotes, plus the commands inside `$(...)`,
 * backticks and `sh -c '...'`.
 */
function simpleCommands(line: string, depth: number): string[][] {
  if (depth > MAX_DEPTH) return [];
  const out: string[][] = [];
  const nested: string[] = [];
  let words: Token[] = [];
  let word = "";
  let quoted = false;
  let has = false;
  const endWord = () => {
    if (has) words.push({ text: word, quoted });
    word = "";
    quoted = false;
    has = false;
  };
  const endCommand = () => {
    endWord();
    if (words.length) out.push(...unwrap(words, depth, nested));
    words = [];
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      if (line[i + 1] !== "\n") {
        word += line[i + 1];
        has = true;
      }
      i++;
    } else if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      const stop = end < 0 ? line.length : end;
      word += line.slice(i + 1, stop);
      has = true;
      quoted = true;
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      let inner = "";
      while (j < line.length && line[j] !== '"') {
        if (line[j] === "\\" && j + 1 < line.length) j++;
        inner += line[j];
        j++;
      }
      // A command substitution runs even inside double quotes.
      nested.push(...substitutions(inner));
      word += inner;
      has = true;
      quoted = true;
      i = j;
    } else if (ch === "$" && line[i + 1] === "(") {
      const end = closing(line, i + 1);
      nested.push(line.slice(i + 2, end));
      word += "$()";
      has = true;
      i = end;
    } else if (ch === "`") {
      const end = line.indexOf("`", i + 1);
      const stop = end < 0 ? line.length : end;
      nested.push(line.slice(i + 1, stop));
      word += "$()";
      has = true;
      i = stop;
    } else if (ch === ";" || ch === "\n" || ch === "|" || ch === "&") {
      // `>&2`, `2>&1` and `&>` are redirects, not the end of a command.
      if (ch === "&" && (line[i - 1] === ">" || line[i + 1] === ">")) {
        word += ch;
        has = true;
      } else {
        endCommand();
      }
    } else if (ch === "(" || ch === ")") {
      endCommand();
    } else if (ch === "{" || ch === "}") {
      // `{}` and `${x}` are words; a lone brace opens or closes a group.
      const lone =
        !has && (ch === "}" || /\s/.test(line[i + 1] ?? " "));
      if (lone) endCommand();
      else {
        word += ch;
        has = true;
      }
    } else if (ch === " " || ch === "\t") {
      endWord();
    } else if (ch === "#" && !has) {
      const end = line.indexOf("\n", i);
      i = end < 0 ? line.length : end - 1;
    } else {
      word += ch;
      has = true;
    }
  }
  endCommand();
  for (const inner of nested) out.push(...simpleCommands(inner, depth + 1));
  return out;
}

function closing(line: string, open: number): number {
  let level = 0;
  for (let i = open; i < line.length; i++) {
    if (line[i] === "(") level++;
    else if (line[i] === ")" && --level === 0) return i;
  }
  return line.length;
}

function substitutions(inner: string): string[] {
  const out: string[] = [];
  for (let i = 0; i < inner.length; i++) {
    if (inner[i] === "$" && inner[i + 1] === "(") {
      const end = closing(inner, i + 1);
      out.push(inner.slice(i + 2, end));
      i = end;
    } else if (inner[i] === "`") {
      const end = inner.indexOf("`", i + 1);
      if (end < 0) break;
      out.push(inner.slice(i + 1, end));
      i = end;
    }
  }
  return out;
}

const SHELLS = new Set(["sh", "bash", "zsh", "dash", "ksh", "fish"]);
/** Wrappers that run the rest of their words as a command. */
const WRAPPERS = new Set([
  "env",
  "command",
  "exec",
  "time",
  "nohup",
  "nice",
  "ionice",
  "caffeinate",
  "stdbuf",
  "unbuffer",
  "builtin",
  "npx",
  "pnpx",
  "bunx",
  "uvx",
  "then",
  "do",
  "else",
  "if",
  "while",
  "until",
  "!",
]);

function base(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/** The command the words really run, past assignments and wrappers. A shell's
 * `-c` script and `xargs`/`find -exec` payloads come back as more commands. */
function unwrap(words: Token[], depth: number, nested: string[]): string[][] {
  let at = 0;
  for (;;) {
    while (at < words.length && !words[at].quoted && /^[A-Za-z_][A-Za-z0-9_]*=/.test(words[at].text)) {
      at++;
    }
    const name = at < words.length ? base(words[at].text) : "";
    if (name === "timeout" || name === "gtimeout") {
      at++;
      while (at < words.length && words[at].text.startsWith("-")) {
        at += /^-[sk]$/.test(words[at].text) ? 2 : 1;
      }
      at++;
    } else if (WRAPPERS.has(name)) {
      at++;
      while (at < words.length && /^-/.test(words[at].text) && name !== "!") at++;
    } else {
      break;
    }
  }
  const argv = words.slice(at).map((token) => token.text);
  if (argv.length === 0) return [];
  const name = base(argv[0]);
  const out: string[][] = [argv];
  if (SHELLS.has(name)) {
    const c = argv.findIndex((arg, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    if (c > 0 && argv[c + 1] !== undefined) nested.push(argv[c + 1]);
  } else if (name === "eval") {
    nested.push(argv.slice(1).join(" "));
  } else if (name === "xargs") {
    let i = 1;
    while (i < argv.length && argv[i].startsWith("-")) {
      i += /^-[IEeLlnPsd]$/.test(argv[i]) ? 2 : 1;
    }
    if (i < argv.length) out.push(...unwrap(words.slice(at + i), depth, nested));
  } else if (name === "find") {
    for (let i = 1; i < argv.length; i++) {
      if (/^-(exec|execdir|ok|okdir)$/.test(argv[i]) && argv[i + 1]) {
        const end = argv.findIndex((arg, j) => j > i && (arg === ";" || arg === "+"));
        out.push(argv.slice(i + 1, end < 0 ? undefined : end));
      }
    }
  }
  return out;
}

function flags(argv: string[]): { short: Set<string>; long: Set<string> } {
  const short = new Set<string>();
  const long = new Set<string>();
  for (const arg of argv.slice(1)) {
    if (arg === "--") break;
    if (arg.startsWith("--")) long.add(arg.slice(2).split("=")[0]);
    else if (/^-[A-Za-z]+$/.test(arg)) for (const ch of arg.slice(1)) short.add(ch);
  }
  return { short, long };
}

function operands(argv: string[]): string[] {
  const out: string[] = [];
  let literal = false;
  for (const arg of argv.slice(1)) {
    if (!literal && arg === "--") literal = true;
    else if (literal || !arg.startsWith("-")) out.push(arg);
  }
  return out;
}

/** Folders any build can make again: deleting one loses nothing. */
const REBUILDABLE = new Set([
  "node_modules",
  "dist",
  "build",
  "target",
  "coverage",
  "__pycache__",
  "DerivedData",
  ".next",
  ".turbo",
  ".cache",
  ".vite",
  ".parcel-cache",
  ".pytest_cache",
  ".mypy_cache",
  ".ruff_cache",
  ".gradle",
]);

const TEMP_ROOT = /^(\/tmp|\/private\/tmp|\/var\/tmp|\/var\/folders|\/private\/var\/folders|\$TMPDIR|\$\{TMPDIR\})(\/|$)/;

/** A path whose loss does not matter: inside a temp folder, or a folder a
 * build makes again. Anything with `..`, `~`, a glob at the top or another
 * variable is not known to be safe. */
function safeToDelete(path: string): boolean {
  // `dist/*` empties the folder: the same loss as the folder itself.
  const clean = path.replace(/\/\*$/, "").replace(/\/+$/, "");
  if (clean === "" || clean.split("/").includes("..")) return false;
  if (TEMP_ROOT.test(clean)) {
    // The temp folder itself is not a throwaway.
    return clean.replace(TEMP_ROOT, "").length > 0;
  }
  if (/[~$*?]/.test(clean.replace(/\/[^/]*$/, "")) || clean.startsWith("~")) return false;
  return REBUILDABLE.has(base(clean));
}

const DELETES = "It deletes files for good.";
const GIT_LOSES = "It throws away git work that cannot be brought back.";
const REMOTE = "It rewrites or deletes what is on the git remote.";
const ROOT = "It runs with administrator rights.";
const DISK = "It can wipe a disk.";
const DATA = "It deletes data for good.";
const CLOUD = "It deletes cloud or hosting resources.";
const PUBLISH = "It publishes a package for everyone, which cannot be undone.";
const REMOTE_SCRIPT = "It runs a script straight from the internet.";
const ACCESS = "It changes who can open every file there.";
const POWER = "It shuts down or restarts this computer.";

const SQL_LOSS =
  /\b(drop\s+(database|schema|table|index|view|user|role)|truncate\s+(table\s+)?[\w."`]+|delete\s+from\s+[\w."`]+\s*(;|$)|flushall|flushdb|dropDatabase\s*\(|\.drop\s*\(|deleteMany\s*\(\s*\{\s*\}\s*\))/i;
const SQL_CLIENTS = new Set([
  "psql",
  "mysql",
  "mariadb",
  "sqlite3",
  "mongosh",
  "mongo",
  "redis-cli",
  "bq",
  "clickhouse-client",
  "duckdb",
  "sqlcmd",
  "turso",
]);

function dangerousArgv(argv: string[]): string | null {
  const name = base(argv[0]);
  const rest = argv.slice(1);
  const { short, long } = flags(argv);
  const has = (...words: string[]) => words.some((word) => rest.includes(word));
  const sub = rest.filter((arg) => !arg.startsWith("-"));

  switch (name) {
    case "sudo":
    case "doas":
    case "su":
      return ROOT;
    case "rm": {
      const recursive = short.has("r") || short.has("R") || long.has("recursive");
      if (!recursive) return null;
      // No target on the line (`xargs rm -rf`) means it cannot be judged.
      const targets = operands(argv);
      return targets.length > 0 && targets.every(safeToDelete) ? null : DELETES;
    }
    case "find": {
      const start = rest.find((arg) => !arg.startsWith("-")) ?? ".";
      const removes =
        rest.includes("-delete") ||
        rest.some(
          (arg, i) =>
            /^-(exec|execdir|ok|okdir)$/.test(arg) && base(rest[i + 1] ?? "") === "rm",
        );
      return removes && !TEMP_ROOT.test(start) ? DELETES : null;
    }
    case "shutdown":
    case "reboot":
    case "halt":
    case "poweroff":
      return POWER;
    case "shred":
    case "srm":
      return DELETES;
    case "dd":
      return rest.some((arg) => /^of=\/dev\//.test(arg)) ? DISK : null;
    case "diskutil":
      return rest.some((arg) => /^(erase|partitionDisk|zeroDisk|randomDisk|secureErase|reformat)/i.test(arg)) ||
        (has("apfs") && rest.some((arg) => /^delete/i.test(arg)))
        ? DISK
        : null;
    case "fdisk":
    case "parted":
    case "wipefs":
      return DISK;
    case "crontab":
      return short.has("r") ? DATA : null;
    case "git":
      return dangerousGit(rest);
    case "gh":
      return (sub[0] === "repo" && sub[1] === "delete") ||
        (sub[0] === "release" && sub[1] === "delete") ||
        (sub[0] === "api" && rest.some((arg, i) => /^(-X|--method)$/.test(arg) && /^delete$/i.test(rest[i + 1] ?? "")))
        ? REMOTE
        : null;
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun":
      if (sub[0] === "publish") return PUBLISH;
      if (name !== "bun" && sub[0] === "unpublish") return PUBLISH;
      if (sub[0] === "exec" || sub[0] === "dlx" || sub[0] === "x") {
        const run = rest.slice(rest.indexOf(sub[0]) + 1).filter((arg) => arg !== "--");
        return run.length ? dangerousArgv(run) : null;
      }
      return null;
    case "cargo":
      return sub[0] === "publish" || sub[0] === "yank" ? PUBLISH : null;
    case "twine":
      return sub[0] === "upload" ? PUBLISH : null;
    case "gem":
      return sub[0] === "push" || sub[0] === "yank" ? PUBLISH : null;
    case "pod":
      return sub[0] === "trunk" && sub[1] === "push" ? PUBLISH : null;
    case "terraform":
    case "tofu":
      return sub[0] === "destroy" || (sub[0] === "apply" && has("-destroy", "--destroy")) ? CLOUD : null;
    case "pulumi":
      return sub[0] === "destroy" || (sub[0] === "stack" && sub[1] === "rm") ? CLOUD : null;
    case "kubectl":
    case "oc":
      return sub[0] === "delete" || sub[0] === "drain" ? CLOUD : null;
    case "helm":
      return sub[0] === "uninstall" || sub[0] === "delete" ? CLOUD : null;
    case "docker":
    case "podman":
    case "docker-compose":
      return dangerousDocker(name, rest, sub);
    case "gcloud":
    case "az":
    case "doctl":
    case "oci":
      return sub.some((arg) => /^(delete|destroy|purge|remove)$/.test(arg)) ? CLOUD : null;
    case "aws":
      return sub.some((arg) => /^(delete-|terminate-|deregister-|purge-|rb$)/.test(arg)) ||
        (sub[0] === "s3" && sub[1] === "rm" && has("--recursive")) ||
        (sub[0] === "s3" && sub[1] === "sync" && has("--delete"))
        ? CLOUD
        : null;
    case "gsutil":
      return (sub[0] === "rm" && (short.has("r") || short.has("R") || short.has("a"))) || sub[0] === "rb" ? CLOUD : null;
    case "firebase":
      return sub.some((arg) => /(^|:)(delete|disable|destroy)$/.test(arg)) ? CLOUD : null;
    case "supabase":
      return (sub[0] === "db" && sub[1] === "reset") || sub.includes("delete") ? DATA : null;
    case "vercel":
    case "netlify":
    case "wrangler":
    case "railway":
    case "render":
      return sub.some((arg) => /(^|:)(rm|remove|delete|destroy)$/.test(arg)) ? CLOUD : null;
    case "fly":
    case "flyctl":
    case "heroku":
      return sub.some((arg) => /(^|:)(destroy|delete)$/.test(arg)) ? CLOUD : null;
    case "dropdb":
    case "dropuser":
      return DATA;
    case "prisma":
      return (sub[0] === "migrate" && sub[1] === "reset") || has("--force-reset") ? DATA : null;
    case "rails":
    case "rake":
      return sub.some((arg) => /^db:(drop|reset|purge)/.test(arg)) ? DATA : null;
    default:
      if (SQL_CLIENTS.has(name) && rest.some((arg) => SQL_LOSS.test(arg))) return DATA;
      if (/^mkfs(\.|$)/.test(name)) return DISK;
      if (name === "chmod" || name === "chown") {
        const everything = operands(argv).some((arg) => /^(\/|~|\$HOME|\/Users\/[^/]+)\/?$/.test(arg));
        return (short.has("R") || long.has("recursive")) && everything ? ACCESS : null;
      }
      return null;
  }
}

function dangerousGit(rest: string[]): string | null {
  // Skip `-C dir`, `-c key=value` and other options before the subcommand.
  let i = 0;
  while (i < rest.length && rest[i].startsWith("-")) {
    i += /^(-C|-c|--git-dir|--work-tree|--namespace)$/.test(rest[i]) ? 2 : 1;
  }
  const sub = rest[i];
  const args = rest.slice(i + 1);
  const has = (...words: string[]) => words.some((word) => args.includes(word));
  const shortFlag = (ch: string) => args.some((arg) => /^-[A-Za-z]+$/.test(arg) && arg.includes(ch));
  const paths = args.filter((arg) => !arg.startsWith("-"));
  const whole = (path: string) => /^(\.|\.\/|:\/|\*|:\(top\))$/.test(path);
  switch (sub) {
    case "push":
      return has("--force", "--force-with-lease", "--force-if-includes", "--delete", "--mirror", "--prune") ||
        args.some((arg) => /^--force-with-lease=/.test(arg)) ||
        shortFlag("f") ||
        shortFlag("d") ||
        paths.some((arg) => /^[+:]/.test(arg))
        ? REMOTE
        : null;
    case "reset":
      return has("--hard") ? GIT_LOSES : null;
    case "clean":
      return (shortFlag("f") || has("--force")) && !shortFlag("n") && !has("--dry-run") ? GIT_LOSES : null;
    case "checkout":
      return has("-f", "--force") || paths.some(whole) ? GIT_LOSES : null;
    case "restore":
      return paths.some(whole) && !(has("--staged", "-S") && !has("--worktree", "-W")) ? GIT_LOSES : null;
    case "stash":
      return args[0] === "drop" || args[0] === "clear" ? GIT_LOSES : null;
    case "branch":
      return shortFlag("D") || (has("--delete") && has("--force")) || (shortFlag("d") && has("--force")) ? GIT_LOSES : null;
    case "worktree":
      return args[0] === "remove" && (has("--force") || shortFlag("f")) ? GIT_LOSES : null;
    case "filter-branch":
    case "filter-repo":
      return GIT_LOSES;
    case "reflog":
      return args[0] === "expire" || args[0] === "delete" ? GIT_LOSES : null;
    case "gc":
      return args.some((arg) => /^--prune=(now|all)/.test(arg)) ? GIT_LOSES : null;
    case "update-ref":
      return shortFlag("d") ? GIT_LOSES : null;
    default:
      return null;
  }
}

function dangerousDocker(name: string, rest: string[], sub: string[]): string | null {
  const has = (...words: string[]) => words.some((word) => rest.includes(word));
  const compose = name === "docker-compose" ? sub : sub[0] === "compose" ? sub.slice(1) : null;
  if (compose) {
    return compose[0] === "down" && (has("-v", "--volumes") || rest.some((arg) => /^-[a-z]*v[a-z]*$/.test(arg)))
      ? DATA
      : null;
  }
  if (sub[0] === "volume" && (sub[1] === "rm" || sub[1] === "prune" || sub[1] === "remove")) return DATA;
  if (sub[0] === "system" && sub[1] === "prune" && has("--volumes")) return DATA;
  return null;
}

/** `curl ... | sh`: a pipe from a download into a shell. Needs the whole line. */
export function pipesDownloadToShell(command: unknown): boolean {
  const text = commandText(command);
  return /\b(curl|wget)\b[^|;&\n]*\|\s*(sudo\s+)?(ba|z|da|k)?sh\b/.test(text);
}

/** The reason to ask before running `command`, covering the whole line. */
export function dangerReason(command: unknown): string | null {
  return dangerousCommand(command) ?? (pipesDownloadToShell(command) ? REMOTE_SCRIPT : null);
}

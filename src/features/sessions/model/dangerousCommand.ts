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
  return scan(text, 0, new Set(), NO_INPUT);
}

function commandText(command: unknown): string {
  if (typeof command === "string") return command;
  if (Array.isArray(command)) {
    const parts = command.filter((part): part is string => typeof part === "string");
    // `["bash", "-lc", "script"]` already reads as one command line.
    return parts.map((part) => (/[\s;&|<>()$`'"#\\]/.test(part) ? quote(part) : part)).join(" ");
  }
  return "";
}

function quote(part: string): string {
  return `'${part.replace(/'/g, `'\\''`)}'`;
}

/** `quotedAt` is where the first quoted or escaped character sits in `text`. */
type Token = { text: string; quotedAt: number };

type Command = {
  words: Token[];
  /** Its input is the command before it. */
  piped: boolean;
  /** Heredoc bodies and here-strings it reads. */
  docs: string[];
  /** Scripts it reads through `<(...)`. */
  procs: string[];
};

/** What a command reads: documents, and text `echo`ed into its pipe. */
type Input = { docs: string[]; echoed: string[] };

const NO_INPUT: Input = { docs: [], echoed: [] };

type Context = { depth: number; temps: Set<string>; input: Input; procs: string[]; xargs: boolean };

type Heredoc = { command: Command; end: string; literal: boolean; tabs: boolean };

const MAX_DEPTH = 4;

/** The first reason any simple command in the line needs a yes. */
function scan(line: string, depth: number, temps: Set<string>, input: Input): string | null {
  if (depth > MAX_DEPTH) return null;
  const { commands, nested } = parse(line);
  let upstream: Input = NO_INPUT;
  for (const command of commands) {
    if (!command.piped) upstream = NO_INPUT;
    const reads: Input = {
      docs: [...input.docs, ...upstream.docs, ...command.docs],
      echoed: [...input.echoed, ...upstream.echoed],
    };
    const reason = judge(command.words, {
      depth,
      temps,
      input: reads,
      procs: command.procs,
      xargs: false,
    });
    if (reason) return reason;
    trackTemps(command.words, temps);
    const name = base(command.words[0]?.text ?? "");
    upstream = {
      docs: upstream.docs.concat(command.docs),
      echoed:
        name === "echo" || name === "printf"
          ? upstream.echoed.concat(command.words.slice(1).map((word) => word.text).join(" "))
          : upstream.echoed,
    };
  }
  for (const inner of nested) {
    const reason = scan(inner, depth + 1, new Set(temps), NO_INPUT);
    if (reason) return reason;
  }
  return null;
}

/**
 * Every simple command in the line, as its words: split on `;`, `&&`, `||`,
 * `|`, `&` and newlines outside quotes. `nested` holds the lines inside
 * `$(...)`, backticks and `<(...)`. Redirections and heredoc bodies are not
 * words.
 */
function parse(line: string): { commands: Command[]; nested: string[] } {
  const commands: Command[] = [];
  const nested: string[] = [];
  const fresh = (piped: boolean): Command => ({ words: [], piped, docs: [], procs: [] });
  let current = fresh(false);
  let heredocs: Heredoc[] = [];
  let redirect = "";
  let word = "";
  let quotedAt = Infinity;
  let has = false;
  const markQuoted = () => {
    quotedAt = Math.min(quotedAt, word.length);
    has = true;
  };
  const endWord = () => {
    if (has) {
      if (redirect === "<<" || redirect === "<<-") {
        heredocs.push({ command: current, end: word, literal: quotedAt !== Infinity, tabs: redirect === "<<-" });
      } else if (redirect === "<<<") {
        current.docs.push(word);
      } else if (!redirect) {
        current.words.push({ text: word, quotedAt });
      }
      redirect = "";
    }
    word = "";
    quotedAt = Infinity;
    has = false;
  };
  const endCommand = (piped?: boolean) => {
    endWord();
    redirect = "";
    const used =
      current.words.length > 0 ||
      current.docs.length > 0 ||
      current.procs.length > 0 ||
      heredocs.some((doc) => doc.command === current);
    if (used) {
      commands.push(current);
      current = fresh(piped ?? false);
    } else if (piped !== undefined) {
      current.piped = piped;
    }
  };
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\" && i + 1 < line.length) {
      if (line[i + 1] !== "\n") {
        markQuoted();
        word += line[i + 1];
      }
      i++;
    } else if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      const stop = end < 0 ? line.length : end;
      markQuoted();
      word += line.slice(i + 1, stop);
      i = stop;
    } else if (ch === '"') {
      let j = i + 1;
      let inner = "";
      while (j < line.length && line[j] !== '"') {
        if (line[j] === "$" && line[j + 1] === "(") {
          // Quotes inside a substitution do not close the outer ones.
          const end = closing(line, j + 1);
          inner += line.slice(j, end + 1);
          j = end + 1;
          continue;
        }
        if (line[j] === "\\" && j + 1 < line.length) j++;
        inner += line[j];
        j++;
      }
      // A command substitution runs even inside double quotes.
      for (const sub of substitutions(inner)) nested.push(sub);
      markQuoted();
      word += inner;
      i = j;
    } else if (ch === "$" && line[i + 1] === "(") {
      const end = closing(line, i + 1);
      const sub = line.slice(i + 2, end);
      nested.push(sub);
      word += `$(${sub})`;
      has = true;
      i = end;
    } else if (ch === "`") {
      const end = line.indexOf("`", i + 1);
      const stop = end < 0 ? line.length : end;
      const sub = line.slice(i + 1, stop);
      nested.push(sub);
      word += `$(${sub})`;
      has = true;
      i = stop;
    } else if ((ch === "<" || ch === ">") && line[i + 1] === "(") {
      endWord();
      const end = closing(line, i + 1);
      const sub = line.slice(i + 2, end);
      nested.push(sub);
      current.procs.push(sub);
      current.words.push({ text: "<()", quotedAt: Infinity });
      i = end;
    } else if (ch === "<" || ch === ">") {
      // The `2` of `2>` belongs to the redirect.
      if (has && quotedAt === Infinity && /^\d+$/.test(word)) {
        word = "";
        has = false;
      }
      endWord();
      redirect = /^(<<<|<<-|<<|<>|<&|<|>>|>&|>\||>)/.exec(line.slice(i, i + 3))![0];
      i += redirect.length - 1;
    } else if (ch === ";" || ch === "\n") {
      endCommand(ch === ";" ? false : undefined);
      if (ch === "\n" && heredocs.length) {
        i = readHeredocs(line, i, heredocs, nested);
        heredocs = [];
      }
    } else if (ch === "|") {
      const or = line[i + 1] === "|";
      endCommand(!or);
      if (or || line[i + 1] === "&") i++;
    } else if (ch === "&") {
      // `&>` is a redirect, not the end of a command.
      if (line[i + 1] === ">") {
        endWord();
      } else {
        endCommand(false);
        if (line[i + 1] === "&") i++;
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
  return { commands, nested };
}

/** Moves the bodies after the newline at `from` to their commands, and returns
 * where reading goes on. A body with no closing line is read as commands. */
function readHeredocs(line: string, from: number, heredocs: Heredoc[], nested: string[]): number {
  let at = from;
  for (const doc of heredocs) {
    const body: string[] = [];
    let start = at + 1;
    while (start < line.length) {
      const newline = line.indexOf("\n", start);
      const stop = newline < 0 ? line.length : newline;
      const text = line.slice(start, stop);
      if ((doc.tabs ? text.replace(/^\t+/, "") : text) === doc.end) {
        const joined = body.join("\n");
        doc.command.docs.push(joined);
        if (!doc.literal) {
          for (const sub of substitutions(joined)) nested.push(sub);
        }
        at = stop;
        break;
      }
      body.push(text);
      start = stop + 1;
    }
  }
  return at;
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
/** Wrappers that run the rest of their words as a command, each with the
 * options that take the next word as a value. */
const WRAPPERS = new Map<string, string[]>([
  ["env", ["-u", "-C", "--unset", "--chdir"]],
  ["command", []],
  ["exec", ["-a"]],
  ["time", ["-o", "-f"]],
  ["nohup", []],
  ["nice", ["-n", "--adjustment"]],
  ["ionice", ["-c", "-n", "-p", "--class", "--classdata"]],
  ["caffeinate", ["-t", "-w"]],
  ["stdbuf", ["-i", "-o", "-e"]],
  ["unbuffer", []],
  ["builtin", []],
  ["npx", ["-p", "--package"]],
  ["pnpx", ["--package"]],
  ["bunx", ["-p", "--package"]],
  ["uvx", ["--from", "--with", "--python"]],
  ["then", []],
  ["do", []],
  ["else", []],
  ["if", []],
  ["while", []],
  ["until", []],
  ["!", []],
]);

function base(word: string): string {
  return word.slice(word.lastIndexOf("/") + 1);
}

/** `NAME=value`, with the name and `=` outside quotes. */
function assignment(word: Token): RegExpExecArray | null {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word.text);
  return match && match[0].length <= word.quotedAt ? match : null;
}

/** Remembers which variables hold a folder `mktemp` just made. */
function trackTemps(words: Token[], temps: Set<string>) {
  const first = words[0]?.text;
  if (first === "for" || first === "read") {
    for (const word of words.slice(1)) temps.delete(word.text);
    return;
  }
  const rest = /^(export|local|declare|readonly|typeset)$/.test(first ?? "") ? words.slice(1) : words;
  const found = rest.map((word) => ({ word, match: assignment(word) }));
  // `X=1 command` only sets X for that command.
  if (found.some(({ word, match }) => !match && !word.text.startsWith("-"))) return;
  for (const { word, match } of found) {
    if (!match) continue;
    if (/^\$\(\s*mktemp\b[^;&|]*\)$/.test(word.text.slice(match[0].length))) temps.add(match[1]);
    else temps.delete(match[1]);
  }
}

/** Where the first word that is not an option (or an option's value) is. */
function positional(argv: string[], from: number, valued: readonly string[]): number {
  let at = from;
  while (at < argv.length && argv[at].startsWith("-")) {
    at += valued.includes(argv[at]) ? 2 : 1;
  }
  return at;
}

/** The words that are not options or option values. */
function positionals(args: string[], valued: readonly string[]): string[] {
  const out: string[] = [];
  for (let i = positional(args, 0, valued); i < args.length; i = positional(args, i + 1, valued)) {
    out.push(args[i]);
  }
  return out;
}

const DOWNLOAD = /^\s*(curl|wget)\b/;
const DOWNLOAD_SCRIPT = /^\s*\$\(\s*(curl|wget)\b/;

function runScript(script: string, ctx: Context): string | null {
  if (DOWNLOAD_SCRIPT.test(script)) return REMOTE_SCRIPT;
  return scan(script, ctx.depth + 1, new Set(ctx.temps), ctx.input);
}

/** Judges the command the words really run, past assignments and wrappers, and
 * looks inside the ones that run another command. */
function judge(words: Token[], ctx: Context): string | null {
  if (ctx.depth > MAX_DEPTH) return null;
  let at = 0;
  let assigned = false;
  for (;;) {
    while (at < words.length && assignment(words[at])) {
      at++;
      assigned = true;
    }
    const name = at < words.length ? base(words[at].text) : "";
    const valued = WRAPPERS.get(name);
    if (name === "timeout" || name === "gtimeout") {
      at++;
      while (at < words.length && words[at].text.startsWith("-")) {
        at += /^(-s|-k|--signal|--kill-after)$/.test(words[at].text) ? 2 : 1;
      }
      at++;
    } else if (valued) {
      at++;
      while (at < words.length && /^-/.test(words[at].text) && name !== "!") {
        at += valued.includes(words[at].text) ? 2 : 1;
      }
    } else {
      break;
    }
  }
  const argv = words.slice(at).map((token) => token.text);
  if (argv.length === 0) return null;
  const name = base(argv[0]);
  const inside = (from: number, more: Partial<Context> = {}) =>
    from < argv.length ? judge(words.slice(at + from), { ...ctx, ...more, depth: ctx.depth + 1 }) : null;
  const downloads = ctx.procs.some((proc) => DOWNLOAD.test(proc));

  if (name === "sudo" && !assigned && harmlessSudo(argv)) return null;
  if (SHELLS.has(name)) {
    const c = argv.findIndex((arg, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
    if (c > 0 && argv[c + 1] !== undefined) return runScript(argv[c + 1], ctx);
    if (downloads) return REMOTE_SCRIPT;
    for (const doc of ctx.input.docs) {
      const reason = scan(doc, ctx.depth + 1, new Set(ctx.temps), NO_INPUT);
      if (reason) return reason;
    }
    return null;
  }
  if (name === "source" || name === ".") return downloads ? REMOTE_SCRIPT : null;
  if (name === "eval") return runScript(argv.slice(1).join(" "), ctx);
  if (name === "xargs") {
    let i = 1;
    while (i < argv.length && argv[i].startsWith("-")) {
      i += /^-[IEeLlnPsda]$/.test(argv[i]) ? 2 : 1;
    }
    return inside(i, { xargs: true });
  }
  if (name === "find") return judgeFind(argv, ctx);
  if (name === "ssh") {
    const host = positional(argv, 1, ["-p", "-i", "-o", "-l", "-L", "-R", "-D", "-J", "-F", "-b", "-c", "-m"]);
    const remote = argv.slice(host + 1);
    if (remote.length === 0) {
      for (const doc of ctx.input.docs) {
        const reason = scan(doc, ctx.depth + 1, new Set(), NO_INPUT);
        if (reason) return reason;
      }
      return null;
    }
    const script = remote.length === 1 ? remote[0] : remote.map((part) => (/\s/.test(part) ? quote(part) : part)).join(" ");
    return scan(script, ctx.depth + 1, new Set(), ctx.input);
  }
  if (name === "docker" || name === "podman" || name === "docker-compose") {
    let i = positional(argv, 1, DOCKER_VALUES);
    const compose = name === "docker-compose" || argv[i] === "compose";
    if (argv[i] === "compose") i = positional(argv, i + 1, DOCKER_VALUES);
    if (argv[i] === "exec" || (compose && argv[i] === "run")) {
      const container = positional(argv, i + 1, ["-e", "-u", "-w", "--env", "--user", "--workdir", "--env-file"]);
      return inside(container + 1);
    }
  }
  if (name === "bundle" && argv[1] === "exec") return inside(2);
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
    const valued = name === "npm" ? [...PACKAGE_VALUES, "-w"] : PACKAGE_VALUES;
    const i = positional(argv, 1, valued);
    if (argv[i] === "exec" || argv[i] === "dlx" || argv[i] === "x") {
      return inside(positional(argv, i + 1, ["-p", "--package"]));
    }
    if (RUNNABLE.has(argv[i])) return inside(i);
  }
  if (isSqlClient(name, argv)) {
    const texts = [...argv.slice(1), ...ctx.input.docs, ...ctx.input.echoed];
    if (texts.some((text) => SQL_LOSS.test(text))) return DATA;
  }
  return dangerousArgv(argv, ctx);
}

/** `sudo -n true`, `-v`, `-l`, `-k`: asks about rights, runs nothing. */
function harmlessSudo(argv: string[]): boolean {
  const options = argv.slice(1).filter((arg) => arg.startsWith("-"));
  const command = argv.slice(1).filter((arg) => !arg.startsWith("-"));
  const probe = /^(-[nvlkK]+|--non-interactive|--validate|--list|--reset-timestamp)$/;
  if (options.length === 0 || !options.every((arg) => probe.test(arg))) return false;
  return (
    command.length === 0 ||
    (command.length === 1 && command[0] === "true") ||
    options.some((arg) => arg === "--list" || /^-[a-zA-Z]*l/.test(arg))
  );
}

/** A `find` that only removes what comes back by itself. */
function judgeFind(argv: string[], ctx: Context): string | null {
  const args = argv.slice(1);
  const starts: string[] = [];
  for (const arg of args) {
    if (/^-[HLP]$/.test(arg)) continue;
    if (arg.startsWith("-") || arg === "!") break;
    starts.push(arg);
  }
  if (starts.length === 0) starts.push(".");
  let firstRemove = args.indexOf("-delete");
  let onlyFound = true;
  for (let i = 0; i < args.length; i++) {
    if (!/^-(exec|execdir|ok|okdir)$/.test(args[i])) continue;
    let end = i + 1;
    while (end < args.length && args[end] !== ";" && args[end] !== "+") end++;
    const payload = args.slice(i + 1, end);
    if (base(payload[0] ?? "") === "rm") {
      if (firstRemove < 0 || i < firstRemove) firstRemove = i;
      if (!operands(payload).every((target) => target === "{}")) onlyFound = false;
    } else {
      const words = payload.map((text) => ({ text, quotedAt: 0 }));
      const reason = judge(words, { ...ctx, depth: ctx.depth + 1, xargs: false });
      if (reason) return reason;
    }
    i = end;
  }
  if (firstRemove < 0) return null;
  if (starts.every((start) => TEMP_ROOT.test(start) && !start.split("/").includes(".."))) return null;
  const names: number[] = [];
  args.forEach((arg, i) => {
    if (arg === "-name" || arg === "-iname") names.push(i);
  });
  const junk =
    onlyFound &&
    !args.some((arg) => /^(-o|-or|-not|!|,)$/.test(arg)) &&
    names.length > 0 &&
    names[0] < firstRemove &&
    names.every((i) => JUNK_NAME.test(args[i + 1] ?? "") || REBUILDABLE.has(args[i + 1] ?? "")) &&
    starts.every((start) => !/[~$]/.test(start) && !start.split("/").includes("..") && deepEnough(start));
  return junk ? null : DELETES;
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
  "out",
  "target",
  "coverage",
  "test-results",
  "playwright-report",
  "storybook-static",
  "tmp",
  "venv",
  ".venv",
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
/** Files a package manager writes again. */
const LOCKFILES = new Set(["package-lock.json", "pnpm-lock.yaml", "yarn.lock", "bun.lock", "bun.lockb"]);
const JUNK_NAME = /^(\*\.py[co]|\.DS_Store)$/;

const TEMP_ROOT = /^(\/tmp|\/private\/tmp|\/var\/tmp|\/var\/folders|\/private\/var\/folders|\$TMPDIR|\$\{TMPDIR\})(\/|$)/;

/** Relative, or far enough down not to be someone's own top-level folder. */
function deepEnough(path: string): boolean {
  return !path.startsWith("/") || path.split("/").filter(Boolean).length >= 4;
}

/** A path whose loss does not matter: inside a temp folder, or something a
 * build makes again. Anything with `..`, `~` or an unknown variable is not
 * known to be safe. */
function safeToDelete(path: string, temps: Set<string>): boolean {
  // `dist/*` empties the folder: the same loss as the folder itself.
  const clean = path.replace(/\/\*$/, "").replace(/\/+$/, "");
  const parts = clean.split("/");
  if (clean === "" || parts.includes("..")) return false;
  const variable = /^\$(?:\{(\w+)\}|(\w+))(\/|$)/.exec(clean);
  if (variable && temps.has(variable[1] ?? variable[2])) return true;
  if (TEMP_ROOT.test(clean)) {
    // The temp folder itself is not a throwaway.
    return clean.replace(TEMP_ROOT, "").length > 0;
  }
  if (clean.startsWith("~") || /[~$]/.test(parts.slice(0, -1).join("/"))) return false;
  // `.*` matches `..`.
  if (parts.some((part) => part.startsWith(".") && /[*?]/.test(part))) return false;
  const name = base(clean);
  const comesBack = REBUILDABLE.has(name) || LOCKFILES.has(name) || /(^|\/)\.git\/index\.lock$/.test(clean);
  return comesBack && deepEnough(clean);
}

/** A file a plain `rm` should not take without asking: outside the project, or
 * a glob over the whole folder. */
function needsAsking(path: string, temps: Set<string>): boolean {
  if (safeToDelete(path, temps)) return false;
  if (/^(\/|~|\$HOME\b|\$\{HOME\})/.test(path)) {
    return !TEMP_ROOT.test(path) || path.split("/").includes("..");
  }
  const bare = path.replace(/^(\.\/)+/, "");
  return !bare.includes("/") && /[*?]/.test(bare);
}

const DELETES = "It deletes files for good.";
const GIT_LOSES = "It throws away git work that cannot be brought back.";
const REMOTE = "It rewrites or deletes what is on the git remote.";
const ROOT = "It runs with administrator rights.";
const DISK = "It can wipe a disk.";
const DATA = "It deletes data for good.";
const CLOUD = "It deletes cloud or hosting resources.";
const PUBLISH = "It publishes a package for everyone, which cannot be undone.";
const RELEASE = "It publishes a release for everyone.";
const REMOTE_SCRIPT = "It runs a script straight from the internet.";
const ACCESS = "It changes who can open every file there.";
const POWER = "It shuts down or restarts this computer.";

const SQL_LOSS =
  /\b(drop\s+(database|schema|table|index|view|user|role)|truncate\s+(table\s+)?[\w."`]+|delete\s+from\s+[\w."`]+(\s+where\s+(1\s*=\s*1|true))?\s*(;|$)|flushall|flushdb|dropDatabase\s*\(|\.drop\s*\(|deleteMany\s*\(\s*\{\s*\}\s*\))/i;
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

function isSqlClient(name: string, argv: string[]): boolean {
  if (SQL_CLIENTS.has(name)) return true;
  const sub = positionals(argv.slice(1), []);
  if (name === "wrangler") return sub[0] === "d1" && sub[1] === "execute";
  return name === "supabase" && sub[0] === "db";
}

/** Tools a package manager can run by name. */
const RUNNABLE = new Set([
  "prisma",
  "firebase",
  "firebase-tools",
  "rails",
  "rake",
  "wrangler",
  "supabase",
  "vercel",
  "netlify",
]);
const PACKAGE_VALUES = ["--filter", "-F", "-C", "--dir", "--prefix", "--workspace", "--cwd", "--registry"];
const DOCKER_VALUES = [
  "-H",
  "--host",
  "-c",
  "--context",
  "--config",
  "-l",
  "--log-level",
  "-f",
  "--file",
  "-p",
  "--project-name",
  "--profile",
  "--env-file",
  "--project-directory",
];
const KUBE_VALUES = [
  "-n",
  "--namespace",
  "--context",
  "--kube-context",
  "--kubeconfig",
  "--cluster",
  "--user",
  "-s",
  "--server",
  "--as",
];
const AWS_VALUES = ["--profile", "--region", "--endpoint-url", "--output"];

function dangerousArgv(argv: string[], ctx: Context): string | null {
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
      // Under `xargs`, `{}` stands for names nobody can see here.
      const targets = operands(argv).filter((target) => recursive || !ctx.xargs || target !== "{}");
      if (recursive) {
        // No target on the line (`xargs rm -rf`) means it cannot be judged.
        return targets.length > 0 && targets.every((target) => safeToDelete(target, ctx.temps)) ? null : DELETES;
      }
      if (ctx.xargs && targets.length === 0) return DELETES;
      return targets.some((target) => needsAsking(target, ctx.temps)) ? DELETES : null;
    }
    case "truncate": {
      const targets = positionals(rest, ["-s", "-r", "--size", "--reference"]);
      return targets.some((target) => !TEMP_ROOT.test(target)) ? DATA : null;
    }
    case "rsync":
      return rest.some((arg) => /^--del(ete(-[a-z]+)?)?$/.test(arg)) && !short.has("n") && !long.has("dry-run")
        ? DELETES
        : null;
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
    case "gh": {
      const [group, action] = positionals(rest, ["-R", "--repo", "-X", "--method"]);
      if (group === "release" && action === "create") return RELEASE;
      const deletes =
        group === "api" &&
        rest.some(
          (arg, i) =>
            /^(-X|--method=)delete$/i.test(arg) ||
            (/^(-X|--method)$/.test(arg) && /^delete$/i.test(rest[i + 1] ?? "")),
        );
      return deletes || ((group === "repo" || group === "release") && action === "delete") ? REMOTE : null;
    }
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun": {
      const [action] = positionals(rest, name === "npm" ? [...PACKAGE_VALUES, "-w"] : PACKAGE_VALUES);
      if (action === "publish") return PUBLISH;
      return name !== "bun" && action === "unpublish" ? PUBLISH : null;
    }
    case "cargo":
      return sub[0] === "publish" || sub[0] === "yank" ? PUBLISH : null;
    case "uv":
    case "poetry":
      return sub[0] === "publish" ? PUBLISH : null;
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
    case "oc": {
      const [action] = positionals(rest, KUBE_VALUES);
      return action === "delete" || action === "drain" ? CLOUD : null;
    }
    case "helm": {
      const [action] = positionals(rest, KUBE_VALUES);
      return action === "uninstall" || action === "delete" ? CLOUD : null;
    }
    case "docker":
    case "podman":
    case "docker-compose":
      return dangerousDocker(name, rest, positionals(rest, DOCKER_VALUES));
    case "gcloud":
    case "az":
    case "doctl":
    case "oci":
      return sub.some((arg) => /^(delete|destroy|purge|remove)$/.test(arg)) ? CLOUD : null;
    case "aws": {
      const words = positionals(rest, AWS_VALUES);
      return words.some((arg) => /^(delete-|terminate-|deregister-|purge-|rb$)/.test(arg)) ||
        (words[0] === "s3" && words[1] === "rm" && has("--recursive")) ||
        (words[0] === "s3" && words[1] === "sync" && has("--delete"))
        ? CLOUD
        : null;
    }
    case "gsutil":
      return (sub[0] === "rm" && (short.has("r") || short.has("R") || short.has("a"))) || sub[0] === "rb" ? CLOUD : null;
    case "firebase":
    case "firebase-tools":
      return sub.some((arg) => /(^|:)(delete|disable|destroy)$/.test(arg)) ? CLOUD : null;
    case "supabase":
      return (sub[0] === "db" && sub[1] === "reset") || sub.includes("delete") ? DATA : null;
    case "vercel":
    case "netlify":
    case "wrangler":
    case "railway":
    case "render":
      return sub.some((arg) => /(^|:)(rm|remove|delete|destroy)$/.test(arg)) ? CLOUD : null;
    case "heroku":
      if (sub.includes("pg:reset")) return DATA;
      return sub.some((arg) => /(^|:)(destroy|delete)$/.test(arg)) ? CLOUD : null;
    case "fly":
    case "flyctl":
      return sub.some((arg) => /(^|:)(destroy|delete)$/.test(arg)) ? CLOUD : null;
    case "dropdb":
    case "dropuser":
      return DATA;
    case "prisma":
      return (sub[0] === "migrate" && sub[1] === "reset") || has("--force-reset", "--accept-data-loss") ? DATA : null;
    case "rails":
    case "rake":
      return sub.some((arg) => /^db:(drop|reset|purge)/.test(arg)) ? DATA : null;
    case "php":
      return base(sub[0] ?? "") === "artisan" && /^(migrate:fresh|db:wipe)$/.test(sub[1] ?? "") ? DATA : null;
    case "python":
    case "python3":
      return base(sub[0] ?? "") === "manage.py" && sub[1] === "flush" ? DATA : null;
    case "manage.py":
      return sub[0] === "flush" ? DATA : null;
    default:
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
  const i = positional(rest, 0, ["-C", "-c", "--git-dir", "--work-tree", "--namespace"]);
  const sub = rest[i];
  const args = rest.slice(i + 1);
  const has = (...words: string[]) => words.some((word) => args.includes(word));
  const shortFlag = (ch: string) => args.some((arg) => /^-[A-Za-z]+$/.test(arg) && arg.includes(ch));
  const paths = args.filter((arg) => !arg.startsWith("-"));
  const whole = (path: string) => /^(\.|\.\/|:\/|\*|:\(top\))$/.test(path);
  // One named file is a small, meant discard; a folder, glob or dotfile is not.
  const wide = (path: string) => whole(path) || /[*?]/.test(path) || !/[^/]\.[A-Za-z0-9]+$/.test(path);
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
    case "checkout": {
      const dashes = args.indexOf("--");
      const discards = dashes >= 0 ? args.slice(dashes + 1).some(wide) : paths.some(whole);
      return has("-f", "--force") || discards ? GIT_LOSES : null;
    }
    case "switch":
      return has("--force", "--discard-changes") || shortFlag("f") ? GIT_LOSES : null;
    case "restore": {
      const staged = has("--staged") || shortFlag("S");
      const worktree = has("--worktree") || shortFlag("W");
      return !(staged && !worktree) && positionals(args, ["-s", "--source"]).some(wide) ? GIT_LOSES : null;
    }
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
  const shortFlag = (ch: string) => rest.some((arg) => /^-[a-z]+$/.test(arg) && arg.includes(ch));
  const compose = name === "docker-compose" ? sub : sub[0] === "compose" ? sub.slice(1) : null;
  if (compose) {
    return compose[0] === "down" && (has("--volumes") || shortFlag("v")) ? DATA : null;
  }
  if (sub[0] === "volume" && (sub[1] === "rm" || sub[1] === "prune" || sub[1] === "remove")) return DATA;
  if (sub[0] === "system" && sub[1] === "prune" && (has("--volumes", "--all") || shortFlag("a"))) return DATA;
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

/**
 * Shell commands a Mono with full access still asks about first: the ones
 * that cannot be undone and can do real harm (deleting folders, throwing away
 * git work, rewriting what is on a remote, dropping data, destroying cloud
 * resources, publishing a package, running as root).
 *
 * A guard, not a sandbox: it reads the command line, so a script that
 * deletes things from inside Python is not seen. Pure.
 */

/** Why the command needs a yes, in plain words; `null` when it can just run.
 * Paths inside an absolute `cwd` count as relative ones. */
export function dangerReason(command: unknown, opts: { cwd?: string } = {}): string | null {
  const text = commandText(command);
  if (!text) return null;
  const state = fresh(projectFolder(opts.cwd));
  // A home folder or above is no project, but relative paths still start there.
  if (!state.cwd && opts.cwd?.startsWith("/")) {
    state.start = normalize(opts.cwd);
    state.dirs = [state.start];
  }
  if (text.length <= MAX_READ) return scan(text, 0, state, NO_INPUT);
  const read = withoutWritten(text);
  if (read.length <= MAX_READ) return scan(read, 0, state, NO_INPUT);
  // Temp variables and `cd` are not followed, so any file removal asks.
  return removesFiles(read) ? DELETES : scan(read, 0, { ...state, blind: true }, NO_INPUT);
}

/** Following variables and folders through longer lines could take seconds. */
const MAX_READ = 20_000;
const REMOVES = /(?<![-.\w])(rm|rimraf|unlink)(?![-.\w])|-delete\b|--del/;

/** Names something that deletes files, or changes who may open a whole tree. */
function removesFiles(text: string): boolean {
  const bare = text.replace(/["'\\]/g, "");
  return REMOVES.test(bare) || (/\bch(mod|own)\b/.test(bare) && /\s(-[A-Za-z]*R|--recursive)/.test(bare));
}

/** The line without the heredoc bodies that `cat` or `tee` only write out. */
function withoutWritten(line: string): string {
  const { commands, bodies } = parse(line);
  // What closes a loop or `if` may pipe all of it on.
  const closer = (command: Command) => /^(done|fi|esac)$/.test(command.words[0]?.text ?? "");
  if (commands.some((command, i) => closer(command) && commands[i + 1]?.piped)) return line;
  const index = new Map(commands.map((command, i) => [command, i]));
  let out = "";
  let at = 0;
  for (const { command, from, to } of bodies) {
    const name = base(command.words.find((word) => !assignment(word))?.text ?? "");
    const onward = commands[(index.get(command) ?? 0) + 1]?.piped;
    if (!/^(cat|tee)$/.test(name) || command.scope || command.procs.length || onward) continue;
    out += line.slice(at, from);
    at = to;
  }
  return out + line.slice(at);
}

function fresh(cwd: string): State {
  const sets = { temps: new Set<string>(), ever: new Set<string>(), poisoned: new Set<string>(), files: new Set<string>() };
  return { ...sets, dirs: [], passed: [], saved: [], cwd };
}

/** The `cwd` to count paths from; none for a home folder or anything above,
 * where "inside" would cover someone's own files. */
function projectFolder(cwd: string | undefined): string {
  if (!cwd?.startsWith("/")) return "";
  const path = normalize(cwd).replace(/\/$/, "");
  return path.split("/").filter(Boolean).length >= 3 ? path : "";
}

/** Resolves `.` and `..` in an absolute path, keeping a trailing slash. */
function normalize(path: string): string {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === "..") out.pop();
    else if (part && part !== ".") out.push(part);
  }
  return `/${out.join("/")}${path.endsWith("/") && out.length ? "/" : ""}`;
}

/** A path without `//` and `/./`, so folder rules see its real parts. URLs
 * are left as they are. */
function tidy(word: string): string {
  if (word.includes("://")) return word;
  return word.replace(/\/{2,}/g, "/").replace(/\/(\.\/)+/g, "/");
}

function relative(path: string, cwd: string): string {
  if (!cwd) return path;
  // The project may be named through home.
  const home = /^\/(Users|home)\/[^/]+/.exec(cwd)?.[0];
  const real = home ? path.replace(/^(~|\$HOME|\$\{HOME\})(?=\/|$)/, home) : path;
  if (!real.startsWith("/")) return path;
  const full = normalize(real);
  if (full === cwd || full === `${cwd}/`) return ".";
  return full.startsWith(`${cwd}/`) ? full.slice(cwd.length + 1) : path;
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
  /** Files its output is redirected to, and those of them it empties first. */
  writes: string[];
  truncates: string[];
  /** May not run in the shell state the command before it left. */
  breaks: boolean;
  /** Runs only if the command before it worked (`&&`). */
  and: boolean;
  /** The `( ... )` it is in, if any. */
  group: Group | null;
  /** Comes after `||`. */
  or: boolean;
  /** Is in a `{ ... }` that may not run. */
  skippable: boolean;
  /** The innermost `{ ... }` or `( ... )` it is in. */
  scope: Scope | null;
  /** Its `&&` chain runs off to the side. */
  background: boolean;
  /** Is the first command after a `case` pattern. */
  branch: boolean;
};

/** `end` is how many commands had been read when the block closed. */
type Scope = { end: number };

/** A line found inside another, and where among its commands. */
type Nested = { text: string; at: number };

/** A `( ... )` and, once read, what is set inside it. */
type Group = { parent: Group | null; frame?: Frame };
type Frame = { dirs: string[]; lost?: boolean };

/** The frame of `group`: a copy of what surrounds it, made on first use. */
function frameOf(group: Group | null, root: Frame): Frame {
  const fresh: Group[] = [];
  let at = group;
  for (; at && !at.frame; at = at.parent) fresh.push(at);
  let frame = at?.frame ?? root;
  for (let i = fresh.length - 1; i >= 0; i--) {
    frame = { dirs: frame.dirs, lost: frame.lost };
    fresh[i].frame = frame;
  }
  return frame;
}

/** What a command reads: documents, text `echo`ed into its pipe, and whether
 * a download feeds that pipe. */
type Input = { docs: string[]; echoed: string[]; remote: boolean };

const NO_INPUT: Input = { docs: [], echoed: [], remote: false };

/** What earlier commands in the line left behind. */
type State = {
  /** Variables that hold a temp folder. */
  temps: Set<string>;
  /** Variables the line sets to a temp path anywhere. */
  ever: Set<string>;
  /** Variables that are set to something else somewhere: never temp ones. */
  poisoned: Set<string>;
  /** Files a download wrote. */
  files: Set<string>;
  /** Where `cd` went, when that matters. */
  where?: "temp" | "home";
  /** The folders a `cd` may have led to, outside temp ones. */
  dirs: string[];
  /** Folders a later `cd` in this `&&` chain left, which count again after it. */
  passed: string[];
  /** Folders a `popd` may go back to. */
  saved: string[];
  /** The starting folder, when it is no project: it stays a candidate after a
   * `cd` that cannot be read. */
  start?: string;
  /** A `cd` went somewhere unread, so a relative one cannot start from `cwd`. */
  lost?: boolean;
  /** The line is too long to follow variables and `cd`. */
  blind?: boolean;
  /** Arguments of this command that are paths into the project. */
  project?: Set<string>;
  cwd: string;
};

type Context = { depth: number; state: State; input: Input; procs: string[]; xargs: boolean };

type Heredoc = { command: Command; end: string; literal: boolean; tabs: boolean };

/** Where a heredoc body that runs nothing by itself sits in the line. */
type Body = { command: Command; from: number; to: number };

const MAX_DEPTH = 4;
/** Bounds what is carried along a line, so long input stays quick. */
const MAX_CARRIED = 50;

function copy(state: State): State {
  const { temps, ever, poisoned, files } = state;
  return {
    ...state,
    temps: new Set(temps),
    ever: new Set(ever),
    poisoned: new Set(poisoned),
    files: new Set(files),
    passed: [],
    project: undefined,
  };
}

const KEYWORDS = new Set(["then", "do", "else", "if", "while", "until", "!"]);

/** The first reason any simple command in the line needs a yes. */
function scan(line: string, depth: number, state: State, input: Input): string | null {
  if (depth > MAX_DEPTH) return null;
  const { commands, nested } = parse(line);
  if (!state.blind) collectPoisoned(line, depth, state.poisoned, state.ever);
  const usable = (name: string) => !state.poisoned.has(name) && !state.poisoned.has(ANY);
  // Temp variables set for the rest of the line, and those set for a while.
  const lasting = new Set([...state.temps].filter(usable));
  const brief = new Map<string, Brief>();
  let upstream: Input = NO_INPUT;
  // Where a `( ... )` goes with `cd` is forgotten after it.
  const root: Frame = { dirs: state.dirs, lost: state.lost };
  let group: Group | null = null;
  let frame = root;
  const enter = (next: Group | null) => {
    frame.dirs = state.dirs;
    frame.lost = state.lost;
    group = next;
    frame = frameOf(next, root);
    state.dirs = frame.dirs;
    state.lost = frame.lost;
  };
  // Heredocs read inside loops and groups, which may be piped on as a whole.
  const held: string[] = [];
  // The `if`, `case` and loops that are open.
  const compounds: Compound[] = [];
  const closeCompound = () => {
    const last = compounds.pop();
    if (last) last.open = false;
  };
  const nextBranch = () => {
    closeCompound();
    compounds.push({ open: true });
  };
  let chain = 0;
  let inner = 0;
  const scanNested = (upTo: number): string | null => {
    for (; inner < nested.length && nested[inner].at <= upTo; inner++) {
      const reason = scan(nested[inner].text, depth + 1, copy(state), NO_INPUT);
      if (reason) return reason;
    }
    return null;
  };
  for (let n = 0; n < commands.length; n++) {
    const command = commands[n];
    if (!command.and) chain++;
    // Once a chain is over, any folder it went through may be the one. That
    // holds both in the group being left and in the one being entered.
    const over = command.and ? [] : state.passed;
    if (over.length) state.dirs = folders(over, state.dirs);
    if (command.group !== group) enter(command.group);
    if (over.length) state.dirs = folders(over, state.dirs);
    if (!command.and) state.passed = [];
    if (command.branch) nextBranch();
    for (const word of command.words) {
      if (/^(if|case|while|until|for|select)$/.test(word.text)) compounds.push({ open: true });
      else if (word.text === "else" || word.text === "elif") nextBranch();
      else if (!/^(then|do|time|!)$/.test(word.text)) break;
    }
    if (/^(fi|esac|done)$/.test(command.words[0]?.text ?? "")) closeCompound();
    state.temps = new Set(lasting);
    for (const [name, at] of brief) {
      const here = (at.chain ?? chain) === chain && (at.compound?.open ?? true) && n < (at.scope?.end ?? Infinity);
      if (here) state.temps.add(name);
    }
    if (!command.piped) upstream = NO_INPUT;
    // A `cd` to a temp folder may fail: only what `&&` joins to it is there.
    if (command.breaks || (state.where === "temp" && !command.and)) state.where = undefined;
    const reads: Input = {
      docs: [...input.docs, ...upstream.docs, ...command.docs],
      echoed: [...input.echoed, ...upstream.echoed],
      remote: input.remote || upstream.remote,
    };
    // `done`, `fi` and `esac` speak for all that was read before them.
    const closer = /^(done|fi|esac)$/.test(command.words[0]?.text ?? "");
    if ((compounds.length || command.scope) && held.length < MAX_CARRIED) held.push(...command.docs);
    // `>(sh)` hands what the command reads to a shell.
    if (command.procs.some((proc) => SHELL_PROC.test(proc))) {
      for (const doc of closer ? [...reads.docs, ...held] : reads.docs) {
        const fed = scan(doc, depth + 1, copy(state), NO_INPUT);
        if (fed) return fed;
      }
    }
    const reason =
      scanNested(n) ??
      judgeEmptied(command, state) ??
      (command.truncates.some((file) => overwritesSettings(tidy(withoutPwd(file)), state)) ? SETTINGS : null) ??
      judge(command.words, { depth, state, input: reads, procs: command.procs, xargs: false });
    if (reason) return reason;
    const piped = command.piped || !!commands[n + 1]?.piped;
    const compound = compounds[compounds.length - 1];
    const chained = command.and || command.background;
    const block = compound || command.scope;
    // A pipe stage keeps what it sets to itself, and after `||` it holds only
    // within a block.
    const set = state.blind || piped || (command.or && !block) ? [] : trackTemps(command.words).filter(usable);
    for (const name of set) {
      if (!chained && !command.or && !block) {
        if (lasting.size < MAX_CARRIED) lasting.add(name);
      } else if (brief.size < MAX_CARRIED) {
        brief.set(name, { chain: chained || command.or ? chain : undefined, compound, scope: command.scope });
      }
    }
    const sure = !chained && !command.or && !command.skippable && !compound;
    const next = command.and && !command.or && !command.background && !command.skippable && !compound;
    if (!state.blind && !piped) trackCd(command.words, state, !command.breaks, sure, next);
    const texts = command.words.map((word) => word.text);
    const start = command.words.findIndex((word) => !assignment(word) && !WRAPPERS.has(base(word.text)));
    const name = base(texts[start] ?? "");
    const downloads = name === "curl" || name === "wget";
    const remote = upstream.remote || downloads;
    if (downloads) for (const file of downloadTargets(texts.slice(start))) state.files.add(local(file));
    if (remote) {
      for (const file of command.writes) state.files.add(local(file));
      if (name === "tee") for (const file of texts.slice(start + 1)) state.files.add(local(file));
    }
    const passed = closer || command.scope?.end === n + 1 ? held : [];
    upstream = {
      docs: upstream.docs.concat(command.docs, passed).slice(-MAX_CARRIED),
      echoed:
        name === "echo" || name === "printf"
          ? upstream.echoed.concat(texts.slice(start + 1).join(" ")).slice(-MAX_CARRIED)
          : upstream.echoed,
      remote,
    };
  }
  enter(null);
  state.temps = lasting;
  return scanNested(Infinity);
}

type Compound = { open: boolean };

/** Where a temp variable set for a while still holds. */
type Brief = { chain?: number; compound?: Compound; scope: Scope | null };

function local(path: string): string {
  return path.replace(/^(\.\/)+/, "");
}

/** The files a `curl` or `wget` saves to. */
function downloadTargets(argv: string[]): string[] {
  const out: string[] = [];
  const wget = base(argv[0]) === "wget";
  let byName = false;
  argv.forEach((arg, i) => {
    if (arg.startsWith("--output=") || arg.startsWith("--output-document=")) out.push(arg.slice(arg.indexOf("=") + 1));
    else if (arg === "--output" || arg === "--output-document") out.push(argv[i + 1] ?? "");
    else if (/^-[A-Za-z]+$/.test(arg) && arg.endsWith(wget ? "O" : "o")) out.push(argv[i + 1] ?? "");
    else if (!wget && (/^-[A-Za-z]*O[A-Za-z]*$/.test(arg) || arg === "--remote-name")) byName = true;
  });
  if (byName || (wget && out.length === 0)) {
    for (const arg of argv) if (arg.includes("://")) out.push(base(arg));
  }
  return out;
}

/** `> data.db` with nothing to write: the file is emptied. */
function judgeEmptied(command: Command, state: State): string | null {
  const texts = command.words.map((word) => word.text);
  const nothing =
    texts.length === 0 || texts[0] === ":" || texts[0] === "true" || (texts[0] === "cat" && texts[1] === "/dev/null");
  return nothing && command.truncates.some((file) => losesSecret(relative(file, state.cwd))) ? DATA : null;
}

const HOME = /^(~|\$HOME|\$\{HOME\}|\/(Users|home)\/[^/]+)?\/?$/;

/** The folder a `cd` to `to` leads to, when it is under home or absolute.
 * Temp folders and unread names give none. */
function folderAfter(from: string | undefined, to: string): string | undefined {
  if (to === "") return "~";
  if (TEMP_ROOT.test(to)) return undefined;
  const rooted = /^(\/|~|\$HOME\b|\$\{HOME\})/.test(to);
  if (!rooted && (!from || /^[$-]/.test(to))) return undefined;
  const full = rooted ? to : `${from!.replace(/\/$/, "")}/${to}`;
  // Past any real path length, stop growing and stay unsafe.
  if (full.length > 4096) return "/";
  if (!full.split("/").includes("..")) return full;
  const home = /^(~|\$HOME|\$\{HOME\})(?=\/)/.exec(full)?.[0] ?? "";
  const rest = full.slice(home.length);
  return climbs(rest.replace(/^\/+/, "")) ? "/" : home + normalize(rest);
}

const MAX_FOLDERS = 8;

/** Both lists as one. */
function folders(from: string[], more: string[]): string[] {
  const all = [...new Set([...from, ...more])];
  return all.length > MAX_FOLDERS ? ["/"] : all;
}

/** Marks a folder reached by a relative `cd` out of the project. */
const OUT = "^";

/** Like `folderAfter`, counting from `cwd` when no `cd` named a folder yet. */
function folderFrom(at: string | undefined, to: string, cwd: string): string | undefined {
  if (!cwd || /^([/~$-]|$)/.test(to)) return folderAfter(at?.replace(OUT, ""), to);
  const out = at === undefined || at.startsWith(OUT);
  const folder = folderAfter(at?.replace(OUT, "") ?? cwd, to);
  if (folder === undefined || !out) return folder;
  return relative(folder, cwd).startsWith("/") ? OUT + folder : folder;
}

/** The folders after a `cd`: one that is `sure` to run replaces the ones before
 * it, one that may be skipped adds to them. */
function foldersAfter(from: string[], to: string, sure: boolean, cwd: string): string[] {
  const reached: string[] = [];
  for (const at of from.length ? from : [undefined]) {
    const folder = folderFrom(at, to, cwd);
    if (folder !== undefined) reached.push(folder);
  }
  return folders(sure ? [] : from, reached);
}

/** A temp path, a variable that holds one, or a folder `mktemp` makes here. */
function isTempFolder(to: string, state: State): boolean {
  const variable = /^\$(?:\{(\w+)\}|(\w+))(\/|$)/.exec(to);
  return TEMP_ROOT.test(to) || (variable ? state.temps.has(variable[1] ?? variable[2]) : isTemp(to));
}

/** Notes a `cd` into a temp folder, or to home or `/`. `certain` says the
 * command follows on from the one before, `sure` that it always runs, `next`
 * that what `&&` joins after it runs only where it led. */
function trackCd(words: Token[], state: State, certain: boolean, sure: boolean, next: boolean) {
  const at = words.findIndex(
    (word) => !KEYWORDS.has(word.text) && !/^(builtin|command|time|-.*)$/.test(word.text) && !assignment(word),
  );
  const name = words[at]?.text ?? "";
  // Skip the options of `cd`.
  let arg = at + 1;
  while (/^-[LPe@]+$/.test(words[arg]?.text ?? "")) arg++;
  if (words[arg]?.text === "--") arg++;
  const to = tidy(words[arg]?.text ?? "");
  if (name === "pushd" || name === "popd") state.where = undefined;
  // Which folder `popd` returns to is not worked out: all of them stay.
  if (name === "popd") state.dirs = folders(state.dirs, state.saved);
  if (name === "pushd") state.saved = folders(state.saved, state.dirs);
  if (name === "cd" || name === "pushd") {
    const from = state.lost ? "" : state.cwd;
    const before = state.dirs;
    const only = foldersAfter(state.dirs, to, true, from);
    if (!only.length) state.lost = true;
    if (next && (only.length || TEMP_ROOT.test(to))) {
      state.passed = folders(state.passed, state.dirs);
      state.dirs = only;
    } else {
      state.dirs = foldersAfter(state.dirs, to, sure, from);
    }
    if (state.start && isTempFolder(to, state)) {
      // The `cd` may fail and `;` go on: where it was counts again after the chain.
      state.passed = folders(state.passed, before);
    } else if (state.start && !only.length) {
      // Unread, so it may not have left the home folder it started in.
      state.dirs = folders(state.dirs, [state.start]);
    }
  }
  // These may move elsewhere in ways not read here.
  if (/^(eval|source|\.)$/.test(name) && state.where === "temp") state.where = undefined;
  if (name !== "cd") return;
  const inside = !to.split("/").includes("..");
  if (HOME.test(to)) state.where = "home";
  else if (certain && at === 0 && inside && isTempFolder(to, state)) {
    state.where = "temp";
  } else if (!(state.where === "temp" && inside && !/^[/~$-]/.test(to))) {
    state.where = undefined;
  }
}

/**
 * Every simple command in the line, as its words: split on `;`, `&&`, `||`,
 * `|`, `&` and newlines outside quotes. `nested` holds the lines inside
 * `$(...)`, backticks and `<(...)`. Redirections and heredoc bodies are not
 * words.
 */
function parse(line: string): { commands: Command[]; nested: Nested[]; bodies: Body[] } {
  const commands: Command[] = [];
  const bodies: Body[] = [];
  const nested: Nested[] = [];
  const addNested = (text: string) => nested.push({ text, at: commands.length });
  const fresh = (piped: boolean): Command => ({
    words: [],
    piped,
    docs: [],
    procs: [],
    writes: [],
    truncates: [],
    breaks: false,
    and: false,
    group: null,
    or: false,
    skippable: false,
    scope: null,
    background: false,
    branch: false,
  });
  let group = null as Group | null;
  // Open `{ ... }`: whether each may not run.
  const blocks: boolean[] = [];
  // Open `{ ... }` and `( ... )`.
  const scopes: Scope[] = [];
  const openScope = () => scopes.push({ end: Infinity });
  const closeScope = () => {
    const scope = scopes.pop();
    if (scope) scope.end = commands.length;
  };
  // For each open `case`: whether a pattern comes next.
  const cases: boolean[] = [];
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
  const trackCase = (text: "in" | "esac") => {
    const first = current.words.find((token) => !KEYWORDS.has(token.text))?.text;
    if (text === "in" && first === "case") cases.push(true);
    else if (text === "esac" && first === "esac") cases.pop();
  };
  const endWord = () => {
    if (has) {
      if (redirect === "<<" || redirect === "<<-") {
        if (heredocs.length < MAX_CARRIED) {
          heredocs.push({ command: current, end: word, literal: quotedAt !== Infinity, tabs: redirect === "<<-" });
        }
      } else if (redirect === "<<<") {
        current.docs.push(word);
      } else if (!redirect) {
        current.words.push({ text: word, quotedAt });
        if (quotedAt === Infinity && (word === "in" || word === "esac")) trackCase(word);
      } else if (redirect === ">" || redirect === ">|" || redirect === ">>") {
        current.writes.push(word);
        if (redirect !== ">>") current.truncates.push(word);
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
      current.writes.length > 0 ||
      heredocs.some((doc) => doc.command === current);
    if (used) {
      current.group = group;
      current.skippable = blocks[blocks.length - 1] ?? false;
      current.scope = scopes[scopes.length - 1] ?? null;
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
    } else if (ch === "$" && line[i + 1] === "'") {
      const [text, end] = ansiString(line, i + 2);
      markQuoted();
      word += text;
      i = end;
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
      for (const sub of substitutions(inner)) addNested(sub);
      markQuoted();
      word += inner;
      i = j;
    } else if (ch === "$" && line[i + 1] === "(") {
      const end = closing(line, i + 1);
      const sub = line.slice(i + 2, end);
      addNested(sub);
      word += `$(${sub})`;
      has = true;
      i = end;
    } else if (ch === "`") {
      const end = line.indexOf("`", i + 1);
      const stop = end < 0 ? line.length : end;
      const sub = line.slice(i + 1, stop);
      addNested(sub);
      word += `$(${sub})`;
      has = true;
      i = stop;
    } else if ((ch === "<" || ch === ">") && line[i + 1] === "(") {
      endWord();
      const end = closing(line, i + 1);
      const sub = line.slice(i + 2, end);
      addNested(sub);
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
      // `;;`, `;&` and `;;&` end a `case` branch.
      if (ch === ";" && (line[i + 1] === ";" || line[i + 1] === "&") && cases.length) {
        cases[cases.length - 1] = true;
        i += line[i + 1] === ";" && line[i + 2] === "&" ? 2 : 1;
      }
      if (ch === "\n" && heredocs.length) {
        i = readHeredocs(line, i, heredocs, addNested, bodies);
        heredocs = [];
      }
    } else if (ch === "|") {
      const or = line[i + 1] === "|";
      endCommand(!or);
      if (or) current.breaks = current.or = true;
      if (or || line[i + 1] === "&") i++;
    } else if (ch === "&") {
      // `&>` is a redirect, not the end of a command.
      if (line[i + 1] === ">") {
        endWord();
      } else {
        endCommand(false);
        if (line[i + 1] === "&") {
          current.and = true;
          i++;
        } else {
          // The whole `&&` chain before a single `&` runs off to the side.
          for (let k = commands.length - 1; k >= 0 && !commands[k].background; k--) {
            commands[k].background = true;
            if (!commands[k].and && !commands[k].or) break;
          }
          current.breaks = true;
        }
      }
    } else if (ch === "(" && cases[cases.length - 1] && !has) {
      // The optional `(` before a `case` pattern.
    } else if (ch === "(" || ch === ")") {
      endWord();
      // A `case` pattern's `)` closes no group.
      const pattern = ch === ")" && cases[cases.length - 1];
      endCommand();
      if (pattern) {
        cases[cases.length - 1] = false;
        current.breaks = current.branch = true;
      } else if (ch === "(") {
        group = { parent: group };
        openScope();
      } else {
        group = group?.parent ?? null;
        closeScope();
        current.breaks = true;
      }
    } else if (ch === "{" || ch === "}") {
      // `{}` and `${x}` are words; a lone brace opens or closes a group.
      const lone =
        !has && (ch === "}" || /\s/.test(line[i + 1] ?? " "));
      if (lone) {
        endCommand();
        if (ch === "}") {
          blocks.pop();
          closeScope();
        } else {
          blocks.push(current.or || current.and || current.breaks || (blocks[blocks.length - 1] ?? false));
          openScope();
        }
      } else {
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
  return { commands, nested, bodies };
}

/** Moves the bodies after the newline at `from` to their commands, and returns
 * where reading goes on. A body with no closing line is read as commands. */
function readHeredocs(
  line: string,
  from: number,
  heredocs: Heredoc[],
  addNested: (text: string) => void,
  bodies: Body[],
): number {
  let at = from;
  for (const doc of heredocs) {
    const body: string[] = [];
    const first = at + 1;
    let start = first;
    while (start < line.length) {
      const newline = line.indexOf("\n", start);
      const stop = newline < 0 ? line.length : newline;
      const text = line.slice(start, stop);
      if ((doc.tabs ? text.replace(/^\t+/, "") : text) === doc.end) {
        const joined = body.join("\n");
        doc.command.docs.push(joined);
        const subs = doc.literal ? [] : substitutions(joined);
        for (const sub of subs) addNested(sub);
        if (!subs.length) bodies.push({ command: doc.command, from: first, to: start });
        at = stop;
        break;
      }
      body.push(text);
      start = stop + 1;
    }
  }
  return at;
}

/** A `$'...'` string from `from`: its text, and where its closing quote is. */
function ansiString(line: string, from: number): [string, number] {
  let text = "";
  let i = from;
  for (; i < line.length && line[i] !== "'"; i++) {
    if (line[i] === "\\" && i + 1 < line.length) {
      const next = line[++i];
      text += next === "n" ? "\n" : next === "t" ? "\t" : next;
    } else {
      text += line[i];
    }
  }
  return [text, i];
}

/** The `)` that closes the `(` at `open`. Quoted ones do not count, unless the
 * quotes do not pair up (an apostrophe in a heredoc or comment). */
function closing(line: string, open: number): number {
  let level = 0;
  for (let i = open; i < line.length; i++) {
    const ch = line[i];
    if (ch === "\\") i++;
    else if (ch === "$" && line[i + 1] === "'") i = ansiString(line, i + 2)[1];
    else if (ch === "'") {
      const end = line.indexOf("'", i + 1);
      i = end < 0 ? line.length : end;
    } else if (ch === '"') {
      for (i++; i < line.length && line[i] !== '"'; i++) if (line[i] === "\\") i++;
    } else if (ch === "(") level++;
    else if (ch === ")" && --level === 0) return i;
  }
  level = 0;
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
const SHELL_PROC = /^\s*(\/\S*\/)?(ba|z|da|k|fi)?sh\b/;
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
  ["setsid", []],
  ["dotenv", ["-e", "-v", "-p"]],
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

/** A tool's name without its folder or pinned `@version`. */
function tool(word: string): string {
  return base(word).replace(/(?!^)@.*$/, "");
}

/** `NAME=value`, with the name and `=` outside quotes. */
function assignment(word: Token): RegExpExecArray | null {
  const match = /^([A-Za-z_][A-Za-z0-9_]*)=/.exec(word.text);
  return match && match[0].length <= word.quotedAt ? match : null;
}

/** Stands for every name: something sets variables in ways not read here. */
const ANY = "*";
const DECLARES = /^(export|local|declare|readonly|typeset)$/;
const SETS_NAMES = /^(unset|read|for|select|mapfile|readarray|getopts)$/;

/** A value that is a throwaway folder or file. */
function isTemp(value: string): boolean {
  return (
    /^\$\(\s*mktemp\b[^;&|]*\)$/.test(value) ||
    (TEMP_ROOT.test(value) && value.replace(TEMP_ROOT, "") !== "" && !/\.\.|\$.*\$|[*?\s]/.test(value))
  );
}

/** The command's words past `then`, `builtin` and the like, and its name. */
function commandParts(all: Token[]): { words: Token[]; first: string } {
  const from = all.findIndex((word) => !KEYWORDS.has(word.text) && word.text !== "builtin" && word.text !== "command");
  const words = from < 0 ? [] : all.slice(from);
  // `IFS= read X` runs `read`.
  return { words, first: words.find((word) => !assignment(word))?.text ?? "" };
}

/** Adds to `into` the variables that the line, or a `$( ... )` in it, sets to
 * anything but a temp path, or changes in another way, and to `ever` the ones
 * it sets to a temp path. Emptying or declaring a name before it first gets one
 * changes nothing. */
function collectPoisoned(line: string, depth: number, into: Set<string>, ever: Set<string>) {
  if (depth > MAX_DEPTH) return;
  const { commands, nested } = parse(line);
  let inner = 0;
  const nestedUpTo = (at: number) => {
    for (; inner < nested.length && nested[inner].at <= at; inner++) {
      collectPoisoned(nested[inner].text, depth + 1, into, ever);
    }
  };
  commands.forEach((command, n) => {
    nestedUpTo(n);
    const { words, first } = commandParts(command.words);
    if (/^(eval|source|\.|let)$/.test(first)) into.add(ANY);
    const declares = DECLARES.test(first);
    let leading = true;
    words.forEach((word, i) => {
      const match = assignment(word);
      const appended = /^(\w+)\+=/.exec(word.text);
      const defaulted = /\$\{(\w+):?=/.exec(word.text);
      if (appended) into.add(appended[1]);
      if (defaulted) into.add(defaulted[1]);
      if (match && (leading || declares)) {
        const value = word.text.slice(match[0].length);
        if (isTemp(value)) ever.add(match[1]);
        else if (value !== "" || ever.has(match[1])) into.add(match[1]);
      } else if (SETS_NAMES.test(first) || (declares && i > 0) || (first === "printf" && words[i - 1]?.text === "-v")) {
        const name = word.text.split(/[=[+]/)[0];
        // A bare `export` changes no value.
        const harmless = /^(export|readonly)$/.test(first) ||(/^(local|declare|typeset|unset)$/.test(first) && !ever.has(name));
        if (!harmless) into.add(name);
      }
      leading &&= !!match;
    });
  });
  nestedUpTo(Infinity);
}

/** Names the shell sets itself, so a skipped assignment leaves a real folder. */
const OWN_NAMES = /^(HOME|PWD|OLDPWD|CDPATH|PATH|USER|XDG_\w*)$/;

/** `$T` alone, where every value the line gives `T` is a temp path: at worst it
 * is empty, and deletes nothing. */
function onlyEverTemp(path: string, state: State): boolean {
  const match = /^\$(?:(\w+)|\{(\w+)(?::\?)?\})$/.exec(path);
  const name = match?.[1] ?? match?.[2];
  if (!name || OWN_NAMES.test(name)) return false;
  return state.ever.has(name) && !state.poisoned.has(name) && !state.poisoned.has(ANY);
}

/** `path` as it reads here and from each folder a `cd` may have led to, each
 * with the state to judge it in. */
function inFolders(path: string, state: State): [string, State][] {
  if (state.project?.has(path)) return [[path, { ...state, where: undefined, dirs: [], project: undefined }]];
  const here: [string, State] = [path, { ...state, dirs: [], project: undefined }];
  if (state.where === "temp" || /^[/~$]/.test(path)) return [here];
  const there = { ...state, where: undefined, dirs: [], project: undefined };
  return [here, ...state.dirs.map((dir): [string, State] => [joined(dir, path, state.cwd), there])];
}

/** `path` in `dir`; inside the project it reads as relative. */
function joined(dir: string, path: string, cwd: string): string {
  const rest = local(tidy(path));
  const real = dir.replace(OUT, "");
  const full = relative(rest === "." || rest === "" ? real : (folderAfter(real, rest) ?? "/"), cwd);
  // Climbed out to: no name there counts as safe, as with `../name`.
  return dir.startsWith(OUT) && full.startsWith("/") ? `..${full}` : full;
}

/** The variables a command sets to a folder `mktemp` just made, or the like. */
function trackTemps(all: Token[]): string[] {
  const { words, first } = commandParts(all);
  const rest = DECLARES.test(first) ? words.slice(1) : words;
  const found = rest.map((word) => ({ word, match: assignment(word) }));
  // `X=1 command` only sets X for that command.
  if (found.some(({ word, match }) => !match && !word.text.startsWith("-"))) return [];
  return found.flatMap(({ word, match }) => (match && isTemp(word.text.slice(match[0].length)) ? [match[1]] : []));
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
  return scan(script, ctx.depth + 1, copy(ctx.state), ctx.input);
}

/** A shell: judges its `-c` script, or what it reads. */
function judgeShell(argv: string[], ctx: Context): string | null {
  const c = argv.findIndex((arg, i) => i > 0 && /^-[a-zA-Z]*c[a-zA-Z]*$/.test(arg));
  if (c > 0) {
    const script = argv[c + 1] === "--" ? argv[c + 2] : argv[c + 1];
    if (script !== undefined) return runScript(script, ctx);
  }
  if (ctx.procs.some((proc) => DOWNLOAD.test(proc))) return REMOTE_SCRIPT;
  const file = argv[positional(argv, 1, ["-o", "-O"])];
  const stdin = file === undefined || argv.some((arg) => /^-[a-z]*s[a-z]*$/.test(arg));
  if (stdin && ctx.input.remote) return REMOTE_SCRIPT;
  if (!stdin && ctx.state.files.has(local(file))) return REMOTE_SCRIPT;
  const echoed = stdin ? ctx.input.echoed.map((text) => text.replace(/^-[neE]+ /, "").replace(/\\n/g, "\n")) : [];
  for (const doc of [...ctx.input.docs, ...echoed]) {
    const reason = scan(doc, ctx.depth + 1, copy(ctx.state), NO_INPUT);
    if (reason) return reason;
  }
  return null;
}

/** `python`, `node` and the like, running whatever a download pipes in. */
function runsStdin(name: string, args: string[]): boolean {
  if (!/^(python[\d.]*|node|perl|ruby)$/.test(name)) return false;
  return args[0] === "-" || args.every((arg) => /^-[uBIqOW]+$/.test(arg));
}

/** The command a `docker run` starts, after its options and the image. */
const RUN_VALUES = [
  "-v",
  "--volume",
  "--mount",
  "-e",
  "--env",
  "--env-file",
  "-w",
  "--workdir",
  "-u",
  "--user",
  "-p",
  "--publish",
  "--name",
  "--network",
  "--entrypoint",
  "--platform",
  "-m",
  "--memory",
  "--cpus",
];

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
      if (name === "env") {
        for (let j = at; j < words.length && words[j].text.startsWith("-"); j++) {
          if (words[j].text !== "-S" && words[j].text !== "--split-string") continue;
          return runScript(words.slice(j + 1).map((word) => word.text).join(" "), ctx);
        }
      }
      while (at < words.length && /^-/.test(words[at].text) && name !== "!") {
        at += valued.includes(words[at].text) ? 2 : 1;
      }
    } else {
      break;
    }
  }
  const paths = words.slice(at).map((token) => tidy(withoutPwd(token.text)));
  const argv = paths.map((path) => relative(path, ctx.state.cwd));
  if (argv.length === 0) return null;
  // A path into the project stays one, wherever a `cd` went before it. Only
  // that argument: the others are still read from the `cd` folder.
  const project = new Set(argv.filter((arg, i) => arg !== paths[i]));
  argv.forEach((arg, i) => arg === paths[i] && project.delete(arg));
  ctx = { ...ctx, state: { ...ctx.state, project } };
  const name = tool(argv[0]);
  const inside = (from: number, more: Partial<Context> = {}) =>
    from < argv.length ? judge(words.slice(at + from), { ...ctx, ...more, depth: ctx.depth + 1 }) : null;
  const downloads = ctx.procs.some((proc) => DOWNLOAD.test(proc));

  if (name === "sudo" && !assigned && harmlessSudo(argv)) return null;
  if (argv[0].includes("/") && ctx.state.files.has(local(argv[0]))) return REMOTE_SCRIPT;
  if (SHELLS.has(name)) return judgeShell(argv, ctx);
  if (ctx.input.remote && runsStdin(name, argv.slice(1))) return REMOTE_SCRIPT;
  if (name === "source" || name === ".") {
    return downloads || ctx.state.files.has(local(argv[1] ?? "")) ? REMOTE_SCRIPT : null;
  }
  if (name === "eval") return runScript(argv.slice(1).join(" "), ctx);
  if (name === "trap") {
    const script = argv[argv[1] === "--" ? 2 : 1];
    return script && !script.startsWith("-") ? runScript(script, ctx) : null;
  }
  if (/^(doppler|op|poetry|uv|pipenv)$/.test(name) && positionals(argv.slice(1), [])[0] === "run") {
    const run = argv.indexOf("run");
    const dashes = argv.indexOf("--", run);
    const values = ["--with", "--python", "-p", "--env-file", "--directory", "--project"];
    return inside(dashes >= 0 ? dashes + 1 : positional(argv, run + 1, values));
  }
  if ((name === "kubectl" || name === "oc") && positionals(argv.slice(1), KUBE_VALUES)[0] === "exec") {
    const dashes = argv.indexOf("--");
    return dashes > 0 ? inside(dashes + 1, contained(ctx)) : null;
  }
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
    const there = fresh("");
    if (remote[0] === "--") remote.shift();
    if (remote.length === 0) {
      for (const doc of ctx.input.docs) {
        const reason = scan(doc, ctx.depth + 1, there, NO_INPUT);
        if (reason) return reason;
      }
      return null;
    }
    const script = remote.length === 1 ? remote[0] : remote.map((part) => (/\s/.test(part) ? quote(part) : part)).join(" ");
    return scan(script, ctx.depth + 1, there, ctx.input);
  }
  if (name === "docker" || name === "podman" || name === "docker-compose") {
    let i = positional(argv, 1, DOCKER_VALUES);
    const compose = name === "docker-compose" || argv[i] === "compose";
    if (argv[i] === "compose") i = positional(argv, i + 1, DOCKER_VALUES);
    if (argv[i] === "exec" || (compose && argv[i] === "run")) {
      const container = positional(argv, i + 1, ["-e", "-u", "-w", "--env", "--user", "--workdir", "--env-file"]);
      // `compose run` often mounts the project; `exec` is read as `ssh` is.
      return inside(container + 1, argv[i] === "exec" ? contained(ctx) : {});
    }
    if (argv[i] === "run") return inside(positional(argv, i + 1, RUN_VALUES) + 1) ?? dangerousArgv(argv, ctx);
  }
  if (name === "bundle" && argv[1] === "exec") return inside(2);
  if (name === "npm" || name === "pnpm" || name === "yarn" || name === "bun") {
    const valued = name === "npm" ? [...PACKAGE_VALUES, "-w"] : PACKAGE_VALUES;
    const i = positional(argv, 1, valued);
    if (argv[i] === "exec" || argv[i] === "dlx" || argv[i] === "x") {
      return inside(positional(argv, i + 1, ["-p", "--package"]));
    }
    if (RUNNABLE.has(tool(argv[i] ?? ""))) return inside(i);
  }
  if (isSqlClient(name, argv)) {
    const texts = [...argv.slice(1), ...ctx.input.docs, ...ctx.input.echoed];
    if (texts.some((text) => SQL_LOSS.test(text) || text.split(";").some(changesEveryRow))) return DATA;
  }
  return dangerousArgv(argv, ctx);
}

/** Inside a container: nothing about the folders and variables here holds. */
function contained(ctx: Context): Partial<Context> {
  return { state: { ...fresh(""), blind: ctx.state.blind } };
}

/** `sudo -n true`, `-v`, `-l`, `-k`: asks about rights, runs nothing. */
function harmlessSudo(argv: string[]): boolean {
  const options = argv.slice(1).filter((arg) => arg.startsWith("-"));
  const command = argv.slice(1).filter((arg) => !arg.startsWith("-"));
  const probe = /^(-[nvlkKV]+|--non-interactive|--validate|--list|--reset-timestamp|--version|--help)$/;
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
  const all = starts.flatMap((start) => inFolders(start, ctx.state).map(([path]) => path));
  if (all.every((start) => TEMP_ROOT.test(start) && !start.split("/").includes(".."))) return null;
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
    all.every((start) => !/[~$]/.test(start) && !start.split("/").includes("..") && deepEnough(start));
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
  "Pods",
  ".nuxt",
  ".svelte-kit",
  ".expo",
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
function safeToDelete(path: string, state: State, braces = 0): boolean {
  if (path.length > 4096) return false;
  if (state.project?.has(path)) state = { ...state, where: undefined, dirs: [], project: undefined };
  const group = /^([^{}]*)\{([^{}]*,[^{}]*)\}(.*)$/.exec(path);
  if (group) {
    const choices = group[2].split(",");
    if (braces > 1 || choices.length > 20) return false;
    return choices.every((choice) => safeToDelete(group[1] + choice + group[3], state, braces + 1));
  }
  // `dist/*` empties the folder: the same loss as the folder itself.
  if (onlyEverTemp(path, state)) return true;
  let clean = local(withoutPwd(path)).replace(/\/\*$/, "").replace(/\/+$/, "");
  let parts = clean.split("/");
  if (clean === "" || parts.includes("..")) return false;
  const variable = /^\$(?:\{(\w+)(?::\?)?\}|(\w+))(\/|$)/.exec(clean);
  if (variable && state.temps.has(variable[1] ?? variable[2])) return true;
  if (TEMP_ROOT.test(clean)) {
    // The temp folder itself is not a throwaway.
    return clean.replace(TEMP_ROOT, "").length > 0;
  }
  if (!/^[/~$]/.test(clean)) {
    // After a `cd`, it must be safe in every folder that may have led to,
    // unless this is a temp folder for sure. Project paths read as relative.
    const there = { ...state, where: undefined, dirs: [], project: undefined };
    for (const dir of state.where === "temp" ? [] : state.dirs) {
      if (!safeToDelete(joined(dir, clean, state.cwd), there, braces)) return false;
    }
    // Under home or `/`, a familiar name may still be someone's own folder.
    if (state.where === "home") return false;
    if (state.where === "temp" && !/^[.*?]|\$/.test(clean)) return true;
  }
  const fromHome = /^(~|\$HOME|\$\{HOME\})\//.test(clean);
  clean = clean.replace(/^(~|\$HOME|\$\{HOME\})(?=\/)/, "/Users/_");
  parts = clean.split("/");
  if (clean.startsWith("~") || /[~$]/.test(parts.slice(0, -1).join("/"))) return false;
  // `.*` matches `..`.
  if (parts.some((part) => part.startsWith(".") && /[*?]/.test(part))) return false;
  const name = base(clean);
  const comesBack = REBUILDABLE.has(name) || LOCKFILES.has(name) || /(^|\/)\.git\/index\.lock$/.test(clean);
  // Under home, a glob above the name could match a personal folder.
  if (/^\/(Users|home)\//i.test(clean) && parts.slice(0, -1).some((part) => /[*?[]/.test(part))) return false;
  // `/Users/<name>/` and then at least two parts.
  if (fromHome && parts.length < 5) return false;
  if (comesBack && deepEnough(clean)) return !inPersonalFolder(parts, parts.length - 1);
  return !/[~$]/.test(name) && insideBuild(parts);
}

/** Directly inside one of the folders where people keep their own things. */
function inPersonalFolder(parts: string[], at: number): boolean {
  // The Mac disk ignores case.
  return /^\/(Users|home)\//i.test(parts.join("/")) && PERSONAL.test(parts[at - 1] ?? "");
}

/** Own files and synced folders: iCloud Drive, Dropbox, OneDrive, Google Drive. */
const PERSONAL =
  /^(documents|desktop|downloads|library|pictures|movies|music|dropbox( \(.*\))?|onedrive( - .*)?|google ?drive|my drive|icloud drive|mobile documents|com~apple~clouddocs)$/i;

/** Below a folder that holds only what a build or install wrote. */
function insideBuild(parts: string[]): boolean {
  const at = parts.slice(0, -1).findIndex((part) => BUILD_ROOTS.has(part));
  return at >= 0 && deepEnough(parts.slice(0, at + 1).join("/")) && !inPersonalFolder(parts, at);
}

const BUILD_ROOTS = new Set(["node_modules", ".next", "target", "dist", ".cache", ".turbo", "DerivedData"]);

function withoutPwd(path: string): string {
  return path.replace(/^(\$PWD|\$\{PWD\})(?=\/|$)/, ".");
}

/** Secrets and databases: nothing writes these again. */
const SECRET = /^\.env|\.(db|sqlite[^.]*|pem|key|p12|keystore)$/;
/** Globs over files a build or a run writes again. */
const JUNK_GLOB = /^\*\.(log|tgz|tsbuildinfo|py[co])$/;

function losesSecret(path: string): boolean {
  return SECRET.test(base(path)) && !(TEMP_ROOT.test(path) && !path.split("/").includes(".."));
}

/** A path that leaves the folder it starts in. */
function climbs(path: string): boolean {
  let level = 0;
  for (const part of path.split("/")) {
    if (part === "..") level--;
    else if (part && part !== ".") level++;
    if (level < 0) return true;
  }
  return false;
}

/** A file a plain `rm` should not take without asking: outside the project, a
 * secret or database, an unseen name, or a glob over a whole folder. */
function needsAsking(path: string, state: State): boolean {
  return inFolders(path, state).some(([at, there]) => needsAskingAt(at, there));
}

function needsAskingAt(path: string, state: State): boolean {
  if (safeToDelete(path, state)) return false;
  const bare = local(withoutPwd(path));
  if (bare.startsWith("$") || losesSecret(bare)) return true;
  if (/^(\/|~)/.test(bare)) {
    return !TEMP_ROOT.test(bare) || bare.split("/").includes("..");
  }
  if (climbs(bare)) return true;
  const parts = bare.split("/");
  const last = parts[parts.length - 1];
  return /[*?]/.test(last) && !JUNK_GLOB.test(last) && !insideBuild(parts);
}

/** A dotfile directly in a home folder, or anything in a folder of keys and
 * logins. */
const PERSONAL_SETTING =
  /^(~|\$HOME|\$\{HOME\}|\/(Users|home)\/[^/]+)\/(\.[^/]+$|(\.ssh|\.gnupg|\.aws|\.kube|\.config\/gh)(\/|$))/i;
const BACKUP = /\.(bak|backup|orig|old|save)$/i;

/** Writing over `path` would lose someone's own settings or keys. */
function overwritesSettings(path: string, state: State): boolean {
  if (BACKUP.test(path)) return false;
  const named = relative(path, state.cwd);
  // `../../.zshrc` leaves the project without a `cd`.
  const from = state.cwd && !/^[/~$]/.test(named) && climbs(named) ? joined(state.cwd, named, state.cwd) : named;
  return inFolders(from, state).some(([at]) => PERSONAL_SETTING.test(at.startsWith("/") ? normalize(at) : at));
}

/** The files `cp`, `mv`, `install`, `ln -f`, `tee`, `dd` or `truncate` write over. */
function overwritten(name: string, argv: string[]): string[] {
  const rest = argv.slice(1);
  const { short, long } = flags(argv);
  if (name === "tee") return short.has("a") || long.has("append") ? [] : operands(argv);
  if (name === "dd") return rest.filter((arg) => arg.startsWith("of=")).map((arg) => arg.slice(3));
  if (name === "truncate") return positionals(rest, ["-s", "-r", "--size", "--reference"]);
  if (!/^(cp|mv|install|ln)$/.test(name) || (name === "ln" && !short.has("f") && !long.has("force"))) return [];
  const files = operands(argv);
  const flag = rest.findIndex((arg) => arg === "-t" || arg.startsWith("--target-directory"));
  const target = flag < 0 ? undefined : (rest[flag].split("=")[1] ?? rest[flag + 1]);
  const to = target ?? (files.length > 1 ? files.pop()! : undefined);
  if (to === undefined) return [];
  // Into a folder, each file keeps its name.
  const folder = target !== undefined || to === "." || to.endsWith("/") || HOME.test(to);
  return folder ? [to, ...files.map((file) => `${to.replace(/\/$/, "")}/${base(file)}`)] : [to];
}

const SETTINGS = "It writes over your own settings or keys.";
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
  /\b(drop\s+(database|schema|table|column|index|view|user|role)|truncate\s+(table\s+)?[\w."`]+|flushall|flushdb|dropDatabase\s*\(|\.drop\s*\(|deleteMany\s*\(\s*\{\s*\}\s*\))/i;

/** A `delete` or `update` statement with nothing to narrow it. */
function changesEveryRow(statement: string): boolean {
  if (!/\b(delete\s+from\s+[\w."`]+|update\s+[\w."`]+\s+set\s)/i.test(statement)) return false;
  return !/\bwhere\b/i.test(statement) || /\bwhere\s+(1\s*=\s*1|true)\s*($|returning\b)/i.test(statement);
}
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
  "rimraf",
  "cdk",
  "serverless",
  "sls",
  "changeset",
  "dotenv",
]);
/** `rsync` options that take no value. */
const RSYNC_PLAIN =
  /^(-[avzrlptgoDhPnqucx]+|--(archive|verbose|compress|progress|dry-run|delete(-after|-before|-during)?|checksum|human-readable|stats|quiet))$/;
/** `rsync` options that take the next word as their value. */
const RSYNC_VALUED = /^(-[ef]|--(exclude|include|exclude-from|include-from|files-from|filter|rsh|log-file))$/;

/** A dry run said among options that are all understood, so that it cannot be
 * another option's value. */
function rsyncDryRun(args: string[]): boolean {
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (!arg.startsWith("-")) continue;
    if (RSYNC_VALUED.test(arg)) i++;
    else if (arg === "--dry-run" || (RSYNC_PLAIN.test(arg) && /^-[a-zA-Z]*n/.test(arg))) return true;
    else if (!RSYNC_PLAIN.test(arg) && !/^--[a-z-]+=/.test(arg)) return false;
  }
  return false;
}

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
  const name = tool(argv[0]);
  const rest = argv.slice(1);
  const { short, long } = flags(argv);
  const has = (...words: string[]) => words.some((word) => rest.includes(word));
  const sub = rest.filter((arg) => !arg.startsWith("-"));

  if (overwritten(name, argv).some((path) => overwritesSettings(path, ctx.state))) return SETTINGS;
  const gone = (path: string) => safeToDelete(path, ctx.state);

  switch (name) {
    case "unlink":
      return operands(argv).some((target) => needsAsking(target, ctx.state)) ? DELETES : null;
    case "tar": {
      if (!has("--remove-files")) return null;
      const sources: string[] = [];
      for (let i = 0; i < rest.length; i++) {
        const arg = rest[i];
        // Sources would be read from another folder.
        if (arg === "-C" || arg.startsWith("--directory")) return DELETES;
        if (/^-[A-Za-z]*f$/.test(arg) || arg === "--file" || (i === 0 && /^[A-Za-z]*f[A-Za-z]*$/.test(arg))) i++;
        else if (!arg.startsWith("-") && !(i === 0 && /^[cvzjJ]+$/.test(arg))) sources.push(arg);
      }
      return sources.length > 0 && sources.every(gone) ? null : DELETES;
    }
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
        return targets.length > 0 && targets.every((target) => safeToDelete(target, ctx.state)) ? null : DELETES;
      }
      if (ctx.xargs && targets.length === 0) return DELETES;
      return targets.some((target) => needsAsking(target, ctx.state)) ? DELETES : null;
    }
    case "rimraf":
      return sub.length > 0 && sub.every((target) => safeToDelete(target, ctx.state)) ? null : DELETES;
    case "cp": {
      const [from, ...to] = operands(argv);
      return from === "/dev/null" && to.some(losesSecret) ? DATA : null;
    }
    case "truncate": {
      const targets = positionals(rest, ["-s", "-r", "--size", "--reference"]);
      return targets.some((target) => !TEMP_ROOT.test(target) && !target.endsWith(".log")) ? DATA : null;
    }
    case "rsync": {
      if (has("--remove-source-files", "--remove-sent-files") && !rsyncDryRun(rest)) {
        const paths = rest.filter((arg, i) => !arg.startsWith("-") && !RSYNC_VALUED.test(rest[i - 1] ?? ""));
        if (paths.length < 2 || !paths.slice(0, -1).every(gone)) return DELETES;
      }
      if (!rest.some((arg) => /^--del(ete(-[a-z]+)?)?$/.test(arg))) return null;
      // An option not listed may take a value or write files of its own.
      if (rsyncDryRun(rest)) return null;
      if (!rest.every((arg) => !arg.startsWith("-") || RSYNC_PLAIN.test(arg))) return DELETES;
      const paths = rest.filter((arg) => !arg.startsWith("-"));
      const rebuilt =
        paths.length === 2 &&
        paths.every((path) => !path.includes(":")) &&
        safeToDelete(paths[1], ctx.state);
      return rebuilt ? null : DELETES;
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
      return has("-l", "--list") ? null : DISK;
    case "parted":
    case "wipefs":
      return DISK;
    case "crontab":
      return short.has("r") ? DATA : null;
    case "git":
      return dangerousGit(rest, ctx);
    case "gh": {
      const [group, action] = positionals(rest, ["-R", "--repo", "-X", "--method"]);
      if (group === "release" && action === "create") return has("--draft", "-d") ? null : RELEASE;
      const deletes =
        group === "api" &&
        rest.some(
          (arg, i) =>
            /^(-X|--method=)delete$/i.test(arg) ||
            (/^(-X|--method)$/.test(arg) && /^delete$/i.test(rest[i + 1] ?? "")),
        );
      return deletes ||
        (/^(repo|release|issue|secret)$/.test(group ?? "") && action === "delete") ||
        (group === "repo" && action === "archive")
        ? REMOTE
        : null;
    }
    case "npm":
    case "pnpm":
    case "yarn":
    case "bun": {
      const [action, next] = positionals(rest, name === "npm" ? [...PACKAGE_VALUES, "-w"] : PACKAGE_VALUES);
      if (action === "publish" || (name === "yarn" && action === "npm" && next === "publish")) {
        return has("--dry-run") ? null : PUBLISH;
      }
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
      return sub[0] === "destroy" ||
        (sub[0] === "apply" && has("-destroy", "--destroy", "-auto-approve", "--auto-approve"))
        ? CLOUD
        : null;
    case "cdk":
    case "terragrunt":
      return sub.includes("destroy") ? CLOUD : null;
    case "serverless":
    case "sls":
      return sub[0] === "remove" ? CLOUD : null;
    case "changeset":
      return sub[0] === "publish" ? PUBLISH : null;
    case "alembic":
      return has("downgrade") && has("base") ? DATA : null;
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
      return sub.some((arg) => /^(delete|destroy|purge|remove)$/.test(arg)) ||
        (sub[0] === "storage" && sub[1] === "rm" && (short.has("r") || short.has("R") || long.has("recursive")))
        ? CLOUD
        : null;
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
      return (sub[0] === "db" && sub[1] === "reset" && (long.has("linked") || long.has("db-url"))) ||
        sub.includes("delete")
        ? DATA
        : null;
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
      return sub.some((arg) => /^db:(drop|reset|purge|migrate:reset)/.test(arg)) ? DATA : null;
    case "php":
      return base(sub[0] ?? "") === "artisan" && /^(migrate:fresh|db:wipe)$/.test(sub[1] ?? "") ? DATA : null;
    case "manage.py":
      return sub[0] === "flush" ? DATA : null;
    default:
      if (/^mkfs(\.|$)/.test(name)) return DISK;
      if (/^python[\d.]*$/.test(name)) {
        const module = rest[rest.indexOf("-m") + 1];
        if (has("-m") && module === "twine") return has("upload") ? PUBLISH : null;
        return base(sub[0] ?? "") === "manage.py" && sub[1] === "flush" ? DATA : null;
      }
      if (name === "chmod" || name === "chown") {
        const everything = operands(argv).some((arg) =>
          inFolders(arg, ctx.state).some(([path]) =>
            /^(\/|~|\$HOME|\/Users(\/[^/]+)?|\/home(\/[^/]+)?)\/?$/.test(path.replace(/^\.\.(?=\/)/, "")),
          ),
        );
        return (short.has("R") || long.has("recursive")) && everything ? ACCESS : null;
      }
      return null;
  }
}

function dangerousGit(rest: string[], ctx: Context): string | null {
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
      return has("--hard", "--merge", "--keep") ? GIT_LOSES : null;
    case "rm":
      return (shortFlag("r") && (shortFlag("f") || has("--force")) && !has("--cached")) ? GIT_LOSES : null;
    case "tag":
      return shortFlag("d") || has("--delete") ? GIT_LOSES : null;
    case "submodule": {
      const each = args.indexOf("foreach");
      if (each < 0) return null;
      return runScript(args.slice(positional(args, each + 1, [])).join(" "), ctx);
    }
    case "clean":
      return (shortFlag("f") || has("--force")) && !shortFlag("n") && !has("--dry-run") ? GIT_LOSES : null;
    case "checkout": {
      const dashes = args.indexOf("--");
      const branching = has("-b", "-B", "-t", "--track", "--orphan");
      // With two or more names, the first is the commit and the rest are paths.
      const discards =
        dashes >= 0
          ? args.slice(dashes + 1).some(wide)
          : paths.some((path) => whole(path) || path.endsWith("/")) ||
            (!branching && paths.slice(1).some(wide));
      return has("--force") || shortFlag("f") || discards ? GIT_LOSES : null;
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
      return args[0] === "remove" &&
        (has("--force") || shortFlag("f")) &&
        !paths.slice(1).every((path) => TEMP_ROOT.test(path) && safeToDelete(path, ctx.state))
        ? GIT_LOSES
        : null;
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
  if (sub[0] === "push" || (sub[0] === "image" && sub[1] === "push")) return PUBLISH;
  const removes = sub[0] === "rm" || (sub[0] === "container" && sub[1] === "rm");
  if (removes && (has("--force") || shortFlag("f"))) return DATA;
  if (sub[0] === "volume" &&(sub[1] === "rm" || sub[1] === "prune" || sub[1] === "remove")) return DATA;
  if (sub[0] === "system" && sub[1] === "prune" && (has("--volumes", "--all") || shortFlag("a"))) return DATA;
  return null;
}

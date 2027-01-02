const UNREADABLE = Symbol("unreadable");

/** Stands in a word for what a substitution printed, which is not known here. */
const FILLED = "\u0001";

export type ShellCommand = {
  words: string[];
  /** True when the command ran inside `$(...)`, backticks or `<(...)`: its output is not shown. */
  captured: boolean;
  /** True when the command sends its own output somewhere else: `> file`, `>> file`, `&> file`. */
  redirected: boolean;
};

/** Words that come before a command without being it. */
const BEFORE_COMMAND = new Set(["{", "!", "if", "then", "else", "elif", "do", "while", "until", "time"]);
/** Words that end a block. A redirect after one covers every command inside. */
const BLOCK_END = new Set(["}", "done", "fi", "esac"]);

/**
 * The simple commands a shell script runs, each as its words, or null when the
 * script cannot be read to its end: an open quote, a heredoc with no end, or a
 * construct this reader does not know (a function, a case, `$'...'`). Command
 * substitutions count as commands. Heredoc bodies and comments do not.
 * Variables are left as written.
 */
export function shellCommands(script: string): ShellCommand[] | null {
  const commands: ShellCommand[] = [];
  const heredocs: Array<{ end: string; tabs: boolean }> = [];
  let at = 0;

  const fail = (): never => {
    throw UNREADABLE;
  };

  /** The word after `<<`: where the heredoc's body ends. */
  const delimiter = () => {
    let tabs = false;
    if (script[at] === "-") {
      tabs = true;
      at += 1;
    }
    while (script[at] === " " || script[at] === "\t") {
      at += 1;
    }
    let end = "";
    while (at < script.length) {
      const ch = script[at]!;
      if (/[\s;|&()<>]/.test(ch)) {
        break;
      }
      if (ch === "'" || ch === "\"") {
        const close = script.indexOf(ch, at + 1);
        if (close < 0) {
          fail();
        }
        end += script.slice(at + 1, close);
        at = close + 1;
        continue;
      }
      if (ch === "\\") {
        if (at + 1 >= script.length) {
          fail();
        }
        end += script[at + 1];
        at += 2;
        continue;
      }
      end += ch;
      at += 1;
    }
    if (end === "") {
      fail();
    }
    return { end, tabs };
  };

  /** Skips the bodies of the heredocs opened on the line that just ended. */
  const bodies = () => {
    while (heredocs.length > 0) {
      const { end, tabs } = heredocs[0]!;
      let found = false;
      while (at < script.length && !found) {
        const eol = script.indexOf("\n", at);
        const stop = eol < 0 ? script.length : eol;
        let line = script.slice(at, stop);
        if (line.endsWith("\r")) {
          line = line.slice(0, -1);
        }
        if (tabs) {
          line = line.replace(/^\t+/, "");
        }
        at = eol < 0 ? script.length : eol + 1;
        found = line === end;
      }
      if (!found) {
        fail();
      }
      heredocs.shift();
    }
  };

  /** The text of a double-quoted string; `at` starts after the opening quote. */
  const double = (): string => {
    let text = "";
    while (at < script.length) {
      const ch = script[at]!;
      if (ch === "\"") {
        at += 1;
        return text;
      }
      if (ch === "\\") {
        const next = script[at + 1];
        if (next === undefined) {
          fail();
        }
        at += 2;
        if (next !== "\n") {
          text += next;
        }
        continue;
      }
      if (ch === "`") {
        at += 1;
        list("`", true);
        text += FILLED;
        continue;
      }
      if (ch === "$" && script[at + 1] === "(") {
        at += 2;
        list(")", true);
        text += FILLED;
        continue;
      }
      if (ch === "$" && script[at + 1] === "{") {
        text += expansion();
        continue;
      }
      text += ch;
      at += 1;
    }
    return fail();
  };

  /** A `${...}` inside double quotes. One that holds quotes or commands is not read. */
  const expansion = (): string => {
    const start = at;
    let depth = 0;
    while (at < script.length) {
      const ch = script[at]!;
      if (ch === "\"" || ch === "'" || ch === "`" || ch === "\\") {
        fail();
      }
      if (ch === "$" && script[at + 1] === "(") {
        fail();
      }
      if (ch === "$" && script[at + 1] === "{") {
        depth += 1;
        at += 2;
        continue;
      }
      at += 1;
      if (ch === "}") {
        depth -= 1;
        if (depth === 0) {
          return script.slice(start, at);
        }
      }
    }
    return fail();
  };

  /** Reads commands up to `closer`, or to the end of the script when there is none. */
  function list(closer: ")" | "`" | undefined, captured: boolean): void {
    let words: string[] = [];
    let word: string | null = null;
    let redirected = false;
    let afterGroup = false;
    const endWord = () => {
      if (word !== null) {
        words.push(word);
        word = null;
      }
    };
    const endCommand = () => {
      endWord();
      const first = words.find((entry) => !BEFORE_COMMAND.has(entry));
      if (first === "function" || first === "case") {
        // Code that is only defined, or may not be chosen, is not a command that ran.
        fail();
      }
      if (words.length > 0) {
        commands.push({ words, captured, redirected });
      }
      words = [];
      redirected = false;
      afterGroup = false;
    };
    while (at < script.length) {
      const ch = script[at]!;
      const next = script[at + 1];
      if (ch === "\\") {
        if (next === undefined) {
          fail();
        }
        at += 2;
        if (next !== "\n") {
          word = (word ?? "") + next;
        }
        continue;
      }
      if (ch === "'") {
        const close = script.indexOf("'", at + 1);
        if (close < 0 || word?.endsWith("$")) {
          // `$'...'` has its own escapes; it is not read.
          fail();
        }
        word = (word ?? "") + script.slice(at + 1, close);
        at = close + 1;
        continue;
      }
      if (ch === "\"") {
        at += 1;
        word = (word ?? "") + double();
        continue;
      }
      if (ch === "`") {
        at += 1;
        if (closer === "`") {
          endCommand();
          return;
        }
        list("`", true);
        word = (word ?? "") + FILLED;
        continue;
      }
      if (ch === "(") {
        at += 1;
        if (word === null && words.length === 0) {
          list(")", captured);
          afterGroup = true;
          continue;
        }
        if (word !== null && /[$<>]$/.test(word)) {
          list(")", true);
          word = word.slice(0, -1) + FILLED;
          continue;
        }
        fail();
      }
      if (ch === ")") {
        at += 1;
        if (closer !== ")") {
          fail();
        }
        endCommand();
        return;
      }
      if (ch === " " || ch === "\t" || ch === "\r") {
        endWord();
        at += 1;
        continue;
      }
      if (ch === "\n") {
        endCommand();
        at += 1;
        bodies();
        continue;
      }
      if (ch === ";" || ch === "|") {
        endCommand();
        at += 1;
        continue;
      }
      if (ch === "&") {
        const before = script[at - 1];
        at += 1;
        if (before === ">" || before === "<" || next === ">") {
          word = (word ?? "") + ch;
        } else {
          endCommand();
        }
        continue;
      }
      if (ch === "$" && next === "{") {
        word = (word ?? "") + expansion();
        continue;
      }
      if (ch === ">" && script[at - 1] !== ">" && script[at - 1] !== "<") {
        // Digits right before `>` name what is redirected; only 1 (or none) is the output.
        const other = word !== null && /^\d+$/.test(word) && word !== "1";
        if (!other) {
          if (afterGroup || words.every((entry) => BLOCK_END.has(entry))) {
            if (afterGroup || words.length > 0) {
              // A redirect on a whole block: which commands it covers is not followed.
              fail();
            }
          }
          redirected = true;
        }
        word = (word ?? "") + ch;
        at += 1;
        continue;
      }
      if (ch === "#" && word === null) {
        const eol = script.indexOf("\n", at);
        at = eol < 0 ? script.length : eol;
        continue;
      }
      if (ch === "<" && next === "<") {
        if (script[at + 2] === "<") {
          word = (word ?? "") + "<<<";
          at += 3;
          continue;
        }
        endWord();
        at += 2;
        heredocs.push(delimiter());
        continue;
      }
      word = (word ?? "") + ch;
      at += 1;
    }
    if (closer) {
      fail();
    }
    endCommand();
  }

  try {
    list(undefined, false);
  } catch {
    // Unreadable, or nested too deep to follow: either way nothing is claimed.
    return null;
  }
  if (heredocs.length > 0) {
    return null;
  }
  return commands;
}

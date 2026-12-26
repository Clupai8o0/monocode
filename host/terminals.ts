/** Terminals a phone opens on this machine. The system's own `script` gives each
 * one a real terminal, so nothing has to be built or installed for it. A
 * terminal goes on while the phone sleeps, and only the phone that opened it can
 * read or type in it. */
import { execFile, spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { randomUUID } from "node:crypto";
import { userInfo } from "node:os";
import { StringDecoder } from "node:string_decoder";
import type { HostTerminal, HostTerminalOutput } from "../src/features/connections/model/protocol";

export const TERMINALS_WORK = process.platform === "darwin" || process.platform === "linux";
/** Output kept for a phone that comes back. */
const KEEP = 256 * 1024;
/** Most output in one answer, so a flood stays readable on mobile data. */
const MAX_READ = 64 * 1024;
const MAX_WRITE = 64 * 1024;
const MAX_QUEUED_BYTES = 1024 * 1024;
/** Writers remembered per terminal. An app that starts again is a new one. */
const MAX_WRITERS = 32;
const MAX_WAIT_MS = 25_000;
const MAX_PER_DEVICE = 6;
/** Output comes in bits. A short wait makes one answer of them. */
const GATHER_MS = 8;
/** A terminal nobody typed into or read, and that printed nothing, for this long is not in use. */
export const TERMINAL_QUIET_MS = 30 * 60_000;

export class TerminalInputFull extends Error {}

type Open = Omit<HostTerminal, "length"> & {
  device: string;
  child: ChildProcessWithoutNullStreams;
  /** Empty until the terminal says which one it is. */
  tty: string;
  size: string;
  /** The last write of each writer, so a repeated one types nothing. The one that wrote last comes last. */
  writers: Map<string, number>;
  /** What is kept, and where in all output it starts. */
  text: string;
  start: number;
  wake: Set<() => void>;
  /** When it last printed, or was typed into or read. */
  usedAt: number;
};

function side(value: unknown, most: number): number {
  if (!Number.isInteger(value) || Number(value) < 2 || Number(value) > most) throw new Error("Invalid terminal size");
  return Number(value);
}

/** The engine's own variables hold keys that are not for a shell. Its start files
 * set up the rest, as in any new terminal. */
function shellEnv(shell: string): NodeJS.ProcessEnv {
  const kept = ["HOME", "USER", "LOGNAME", "PATH", "LANG", "LC_ALL", "LC_CTYPE", "TMPDIR", "TZ", "SSH_AUTH_SOCK", "XDG_RUNTIME_DIR"];
  return {
    LANG: "en_US.UTF-8",
    ...Object.fromEntries(kept.flatMap((name) => process.env[name] ? [[name, process.env[name]]] : [])),
    SHELL: shell, TERM: "xterm-256color", COLORTERM: "truecolor", TERM_PROGRAM: "MonoCode",
  };
}

const quoted = (text: string) => `'${text.replace(/'/g, "'\\''")}'`;

/** Not between the two halves of one character. */
function whole(text: string, at: number): number {
  const code = text.charCodeAt(at - 1);
  return code >= 0xd800 && code <= 0xdbff ? at - 1 : at;
}

export class Terminals {
  private readonly all = new Map<string, Open>();
  /** Set when the engine takes no more work: none opens from then on. */
  closed = false;

  constructor(
    private readonly shell = process.env.SHELL || userInfo().shell || "/bin/sh",
    private readonly now: () => number = Date.now,
  ) {}

  /**
   * Those in use: the shell still runs, and it printed, or was typed into or
   * read, in the last half hour. An update would end them. One left open and
   * forgotten is not counted, or it would hold every update back for good.
   */
  get inUseCount(): number {
    const since = this.now() - TERMINAL_QUIET_MS;
    return [...this.all.values()].filter((one) => !one.ended && one.usedAt > since).length;
  }

  /** With `reuse`, the newest one that already runs in that place, if there is one. */
  open(
    device: string, place: { projectId: string; cwd: string }, cols: unknown, rows: unknown, reuse = false,
  ): HostTerminal {
    if (!TERMINALS_WORK) throw new Error("This machine can't open a terminal");
    if (this.closed) throw new Error("Host is stopping");
    const wide = side(cols, 500);
    const high = side(rows, 300);
    const mine = [...this.all.values()].filter((one) => one.device === device);
    const there = reuse && mine.filter((one) =>
      !one.ended && one.projectId === place.projectId && one.cwd === place.cwd).pop();
    if (there) {
      // Handed out again, so it is in use from now.
      there.usedAt = this.now();
      void this.resize(device, there.id, wide, high);
      return this.show(there);
    }
    for (const one of mine) if (one.ended) this.all.delete(one.id);
    if (mine.filter((one) => !one.ended).length >= MAX_PER_DEVICE) {
      throw new Error("Close a terminal first. This phone has the most it can have open");
    }
    // `script` reads from `cat`, because it refuses the kind of pipe Node makes.
    // `kill 0` ends this group, and `cat` with it, once the shell is done.
    const inside = `stty echo cols ${wide} rows ${high}; tty; exec ${quoted(this.shell)} -l`;
    const script = process.platform === "darwin"
      ? 'script -q /dev/null /bin/sh -c "$1"'
      : 'script -qfc "$1" /dev/null';
    const child = spawn("/bin/sh", ["-c", `cat | { ${script}; kill 0; }`, "sh", inside], {
      cwd: place.cwd, env: shellEnv(this.shell), stdio: "pipe", detached: true,
    });
    // Hold input until the terminal's name arrives, or its echo could come first.
    child.stdin.cork();
    const terminal: Open = {
      id: randomUUID(), ...place, startedAt: Date.now(), ended: false,
      device, child, tty: "", size: `${wide} ${high}`, text: "", start: 0, wake: new Set(), writers: new Map(),
      usedAt: this.now(),
    };
    this.all.set(terminal.id, terminal);
    const decoder = new StringDecoder("utf8");
    let first = "";
    const take = (bytes: Buffer) => {
      let text = decoder.write(bytes);
      if (!terminal.tty) {
        // The first line is the terminal's own name, for `resize`.
        first += text;
        const end = first.indexOf("\n");
        if (end < 0 && first.length < 1024) return;
        terminal.tty = first.slice(0, end).match(/\/dev\/[\w/]+/)?.[0] ?? "unknown";
        text = first.slice(end + 1);
        child.stdin.uncork();
        if (terminal.size !== `${wide} ${high}`) void this.fit(terminal);
      }
      this.add(terminal, text);
    };
    child.stdout.on("data", take);
    child.stderr.on("data", take);
    // A shell that is gone can't be written to. The end says so.
    child.stdin.on("error", () => {});
    const end = () => {
      if (terminal.ended) return;
      terminal.ended = true;
      this.wake(terminal);
    };
    child.once("error", end);
    child.once("close", end);
    return this.show(terminal);
  }

  list(device: string): HostTerminal[] {
    return [...this.all.values()].filter((one) => one.device === device && !one.ended).map((one) => this.show(one));
  }

  /** Where a terminal is, or an error for one that isn't there or isn't this phone's. */
  find(device: string, id: unknown): HostTerminal {
    return this.show(this.own(device, id));
  }

  write(device: string, id: unknown, data: unknown, writer?: unknown, seq?: unknown): void {
    const terminal = this.own(device, id);
    let next: [string, number] | undefined;
    if (writer !== undefined || seq !== undefined) {
      if (typeof writer !== "string" || !writer || writer.length > 64 ||
        typeof seq !== "number" || !Number.isSafeInteger(seq) || seq < 1) {
        throw new Error("Invalid request");
      }
      if (seq <= (terminal.writers.get(writer) ?? 0)) return;
      next = [writer, seq];
    }
    if (typeof data !== "string" || !data || data.length > MAX_WRITE) throw new Error("Invalid terminal input");
    const { stdin } = terminal.child;
    if (terminal.ended || !stdin.writable) throw new Error("This terminal has ended");
    const bytes = Buffer.from(data);
    if (stdin.writableLength + bytes.length > MAX_QUEUED_BYTES) {
      throw new TerminalInputFull("Terminal input is full. Wait for the program to read it, then try again");
    }
    stdin.write(bytes);
    if (next) {
      terminal.writers.delete(next[0]);
      terminal.writers.set(...next);
      if (terminal.writers.size > MAX_WRITERS) terminal.writers.delete(terminal.writers.keys().next().value!);
    }
    terminal.usedAt = this.now();
  }

  async resize(device: string, id: unknown, cols: unknown, rows: unknown): Promise<void> {
    const terminal = this.own(device, id);
    const size = `${side(cols, 500)} ${side(rows, 300)}`;
    if (size === terminal.size) return;
    terminal.size = size;
    await this.fit(terminal);
  }

  private async fit({ ended, tty, size }: Open): Promise<void> {
    if (ended || !tty.startsWith("/dev/")) return;
    const [wide, high] = size.split(" ");
    await new Promise<void>((done) => {
      execFile("stty", [process.platform === "darwin" ? "-f" : "-F", tty, "cols", wide, "rows", high],
        { timeout: 5_000 }, () => done());
    });
  }

  /** Output from `from` on. Waits for some when there is none yet. */
  async read(device: string, id: unknown, from: unknown, wait: unknown, signal?: AbortSignal): Promise<HostTerminalOutput> {
    const terminal = this.own(device, id);
    if (!Number.isInteger(from) || Number(from) < 0) throw new Error("Invalid terminal position");
    if (!Number.isInteger(wait) || Number(wait) < 0 || Number(wait) > MAX_WAIT_MS) throw new Error("Invalid timeout");
    const asked = Math.min(Number(from), terminal.start + terminal.text.length);
    terminal.usedAt = this.now();
    if (asked === terminal.start + terminal.text.length && !terminal.ended && Number(wait) > 0) {
      await this.news(terminal, Number(wait), signal);
      if (!terminal.ended) await new Promise((done) => setTimeout(done, GATHER_MS));
      terminal.usedAt = this.now();
    }
    const skipped = asked < terminal.start;
    const at = Math.max(asked, terminal.start) - terminal.start;
    const end = at + MAX_READ < terminal.text.length ? whole(terminal.text, at + MAX_READ) : terminal.text.length;
    return {
      data: terminal.text.slice(at, end),
      next: terminal.start + end,
      ended: terminal.ended && end === terminal.text.length,
      ...(skipped ? { skipped } : {}),
    };
  }

  close(device: string, id: unknown): void {
    this.stop(this.own(device, id));
  }

  /** Those with a terminal here. */
  devices(): string[] {
    return [...this.all.values()].map((one) => one.device);
  }

  /** All of one device, or every one when the engine stops. */
  closeAll(device?: string): void {
    for (const terminal of [...this.all.values()]) {
      if (device === undefined || terminal.device === device) this.stop(terminal);
    }
  }

  private stop(terminal: Open): void {
    this.all.delete(terminal.id);
    if (!terminal.ended && terminal.child.pid) {
      // The shell runs in its own session. It hangs up when its terminal goes.
      // Only this signal does it on Linux: `script` holds back the others, or waits for the shell, which ignores them.
      try {
        process.kill(-terminal.child.pid, "SIGKILL");
      } catch {
        // It ended by itself.
      }
    }
    terminal.ended = true;
    this.wake(terminal);
  }

  private own(device: string, id: unknown): Open {
    const terminal = typeof id === "string" ? this.all.get(id) : undefined;
    if (!terminal || terminal.device !== device) throw new Error("This terminal is closed");
    return terminal;
  }

  private show({ id, projectId, cwd, startedAt, ended, start, text }: Open): HostTerminal {
    return { id, projectId, cwd, startedAt, ended, length: start + text.length };
  }

  private add(terminal: Open, text: string): void {
    if (!text) return;
    terminal.usedAt = this.now();
    terminal.text += text;
    // Twice as much may pile up, so a flood isn't cut again for every bit of it.
    if (terminal.text.length > 2 * KEEP) {
      // From a new line on: half a colour code would show as letters.
      const line = terminal.text.indexOf("\n", terminal.text.length - KEEP);
      const cut = line < 0 ? whole(terminal.text, terminal.text.length - KEEP) : line + 1;
      terminal.text = terminal.text.slice(cut);
      terminal.start += cut;
    }
    this.wake(terminal);
  }

  private wake(terminal: Open): void {
    for (const wake of [...terminal.wake]) wake();
  }

  private news(terminal: Open, wait: number, signal?: AbortSignal): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        terminal.wake.delete(done);
        signal?.removeEventListener("abort", done);
        resolve();
      };
      const timer = setTimeout(done, wait);
      terminal.wake.add(done);
      signal?.addEventListener("abort", done);
      if (signal?.aborted) done();
    });
  }
}

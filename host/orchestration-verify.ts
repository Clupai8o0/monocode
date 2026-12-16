import { spawn } from "node:child_process";
import { secretMask, verificationTail } from "../src/shared/lib/redactSecrets";
import type { VerifyOutcome } from "../src/features/orchestration/model/orchestrationVerify";

export function withoutControlEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^MONOCODE_(CONTROL|APP)_/i.test(key)));
}

type VerifyChunk = { order: number; text: string; mask: Uint8Array; skip: number };

function mergedTail(chunks: VerifyChunk[]): string {
  chunks.sort((a, b) => a.order - b.order);
  const output = chunks.map(({ text, skip }) => text.slice(skip)).join("");
  // A dropped line can start a secret on the other pipe. Carry that mask
  // and the individual pipe masks into the scan of the exact visible merge.
  const beforeClip = chunks.some(({ skip }) => skip > 0)
    ? secretMask(chunks.map(({ text }) => text).join(""))
    : undefined;
  const hidden = new Uint8Array(output.length);
  let offset = 0;
  let visible = 0;
  for (const { text, mask, skip } of chunks) {
    for (let i = skip; i < text.length; i++) {
      hidden[visible++] = mask[i] | (beforeClip?.[offset + i] ?? 0);
    }
    offset += text.length;
  }
  return verificationTail(output, hidden);
}

/** Only this child's process group is ever signalled. */
export function runVerifyCommand(
  cwd: string,
  command: string,
  env: NodeJS.ProcessEnv,
  signal: AbortSignal,
  timeoutMs = 10 * 60_000,
): Promise<VerifyOutcome> {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const windows = process.platform === "win32";
    const child = spawn(windows ? "cmd.exe" : "/bin/sh", [windows ? "/C" : "-c", command], {
      cwd, env: withoutControlEnv(env), stdio: ["ignore", "pipe", "pipe"],
      detached: !windows, windowsHide: true,
    });
    let timedOut = false;
    // Scan each pipe as a whole, keeping raw chunks in read order for the merge.
    let sequence = 0;
    const capture = (pipe: typeof child.stdout) => {
      const chunks: { order: number; text: string }[] = [];
      let length = 0;
      let clipped = false;
      pipe.setEncoding("utf8").on("data", (text: string) => {
        chunks.push({ order: sequence++, text });
        length += text.length;
        while (length > 65_536) {
          clipped = true;
          const first = chunks[0];
          const cut = Math.min(length - 65_536, first.text.length);
          first.text = first.text.slice(cut);
          if (!first.text) chunks.shift();
          length -= cut;
        }
      });
      return () => {
        const output = chunks.map((chunk) => chunk.text).join("");
        // Keep a clipped line for the merged scan, but never display it:
        // the missing prefix may have identified a credential.
        const skip = clipped ? output.indexOf("\n") + 1 || output.length : 0;
        const mask = secretMask(output);
        let offset = 0;
        return chunks.map((chunk) => {
          const start = offset;
          offset += chunk.text.length;
          return { ...chunk, mask: mask.subarray(start, offset), skip: Math.max(0, skip - start) };
        });
      };
    };
    const stdout = capture(child.stdout);
    const stderr = capture(child.stderr);
    const kill = () => {
      if (!child.pid) return;
      if (windows) {
        const killer = spawn("taskkill", ["/PID", String(child.pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
        killer.on("error", (error) => console.error("Could not stop verify process tree:", error));
      } else {
        try {
          process.kill(-child.pid, "SIGKILL");
        } catch (error) {
          // ESRCH: the group is gone. EPERM (macOS): only an unreaped leader is left.
          const code = (error as NodeJS.ErrnoException).code;
          if (code !== "ESRCH" && code !== "EPERM") console.error("Could not stop verify process group:", error);
        }
      }
    };
    const stop = () => {
      kill();
      child.stdout.destroy();
      child.stderr.destroy();
    };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeoutMs);
    const cleanup = () => { clearTimeout(timer); signal.removeEventListener("abort", stop); };
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    child.on("error", (error) => { cleanup(); reject(error); });
    child.on("exit", () => {
      // close waits for inherited pipes; reap background children at shell exit.
      kill();
    });
    child.on("close", (exitCode) => {
      cleanup();
      if (signal.aborted) return reject(signal.reason ?? new Error("Verify cancelled"));
      const output = mergedTail([...stdout(), ...stderr()]);
      resolve({ exitCode, output, timedOut, ms: Date.now() - started });
    });
  });
}

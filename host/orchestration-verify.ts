import { spawn } from "node:child_process";
import { redactSecrets, verificationTail } from "../src/shared/lib/redactSecrets";
import type { VerifyOutcome } from "../src/features/orchestration/model/orchestrationVerify";

export function withoutControlEnv(env: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  return Object.fromEntries(Object.entries(env).filter(([key]) => !/^MONOCODE_(CONTROL|APP)_/i.test(key)));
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
    // Redact each pipe as a whole so a warning on the other pipe cannot
    // split an assignment. Keep the read order for the combined tail.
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
        // A clipped line may have lost the name identifying its value.
        const start = clipped ? output.indexOf("\n") + 1 : 0;
        if (clipped && !start) return [];
        // A fixed-width mask keeps each chunk at its original offset.
        const safe = redactSecrets(output.slice(start), (size) => "•".repeat(size));
        let offset = -start;
        for (const chunk of chunks) {
          const end = offset + chunk.text.length;
          chunk.text = safe.slice(Math.max(0, offset), Math.max(0, end));
          offset = end;
        }
        return chunks;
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
      const chunks = [...stdout(), ...stderr()].sort((a, b) => a.order - b.order);
      // An assignment can also start on one pipe and finish on the other.
      const output = verificationTail(chunks.map((chunk) => chunk.text).join(""));
      resolve({ exitCode, output, timedOut, ms: Date.now() - started });
    });
  });
}

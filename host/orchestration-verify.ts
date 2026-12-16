import { spawn } from "node:child_process";
import { verificationTail } from "../src/shared/lib/redactSecrets";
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
    let output = "";
    let timedOut = false;
    // Keep whole lines for redaction. A partial first line may have lost
    // the assignment name that identifies its value as a credential.
    let clipped = false;
    const append = (chunk: string) => {
      output += chunk;
      if (output.length > 65_536) {
        clipped = true;
        output = output.slice(-65_536);
      }
    };
    child.stdout.setEncoding("utf8").on("data", append);
    child.stderr.setEncoding("utf8").on("data", append);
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
      if (clipped) {
        const newline = output.indexOf("\n");
        output = newline < 0 ? "" : output.slice(newline + 1);
      }
      if (signal.aborted) reject(signal.reason ?? new Error("Verify cancelled"));
      else resolve({ exitCode, output: verificationTail(output), timedOut, ms: Date.now() - started });
    });
  });
}

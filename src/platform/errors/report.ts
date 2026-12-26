import { invoke } from "@tauri-apps/api/core";
import { version as appVersion } from "../../../package.json";
import { fingerprint } from "./fingerprint";

export type ErrorEntry = {
  time: string;
  where: string;
  kind: "error" | "rejection" | "panic" | "boundary" | "reported";
  message: string;
  stack?: string;
  fingerprint: string;
  appVersion: string;
  extra?: Record<string, string | number | boolean>;
};

let pending: ErrorEntry[] = [];
let timer: ReturnType<typeof setTimeout> | undefined;
let appendFailed = false;

function logToConsole(...args: unknown[]): void {
  try {
    console.error(...args);
  } catch {
    // A broken console must not cause another uncaught error.
    return;
  }
}

function appendFailure(error: unknown): void {
  if (!appendFailed) {
    appendFailed = true;
    logToConsole("Error log append failed", error);
  }
}

function normalise(error: unknown): { message: string; stack?: string } {
  try {
    if (error instanceof Error) {
      const stack = error.stack;
      return {
        message: String(error.message),
        stack: typeof stack === "string" ? stack : undefined,
      };
    }
    if (typeof error === "object" && error !== null) {
      return { message: JSON.stringify(error) ?? String(error) };
    }
    return { message: String(error) };
  } catch {
    try {
      return { message: String(error) };
    } catch {
      return { message: "Unprintable thrown value" };
    }
  }
}

function flush(): void {
  if (timer !== undefined) {
    clearTimeout(timer);
    timer = undefined;
  }
  const entries = pending;
  pending = [];
  if (typeof window === "undefined") {
    // The engine has no window behind it. Its own log is where errors go.
    for (const { where, message, stack } of entries) {
      logToConsole(`[monocode] ${where}: ${message}`, ...(stack ? [stack] : []));
    }
    return;
  }
  for (let offset = 0; offset < entries.length; offset += 100) {
    try {
      void invoke("error_log_append", {
        entries: entries.slice(offset, offset + 100),
      }).catch(appendFailure);
    } catch (error) {
      appendFailure(error);
    }
  }
}

/** Internal entry point for capture sources that have a specific kind. */
export function capture(
  error: unknown,
  where: string,
  kind: ErrorEntry["kind"],
  extra?: ErrorEntry["extra"],
): void {
  try {
    const { message, stack } = normalise(error);
    const entry: ErrorEntry = {
      time: new Date().toISOString(),
      where,
      kind,
      message,
      stack,
      fingerprint: fingerprint(where, message, stack),
      appVersion,
      extra,
    };
    pending.push(entry);
    if (timer === undefined) {
      timer = setTimeout(flush, 1000);
    }
    if (import.meta.env.DEV) {
      logToConsole(entry);
    }
  } catch (failure) {
    appendFailure(failure);
  }
}

export function report(
  error: unknown,
  where: string,
  extra?: ErrorEntry["extra"],
): void {
  capture(error, where, "reported", extra);
}

let users = 0;
const onError = (event: ErrorEvent) => {
  capture(event.error ?? event.message, "window:error", "error");
};
const onRejection = (event: PromiseRejectionEvent) => {
  capture(event.reason, "window:unhandledrejection", "rejection");
};

export function installGlobalErrorCapture(): () => void {
  users += 1;
  if (users === 1) {
    window.addEventListener("error", onError);
    window.addEventListener("unhandledrejection", onRejection);
    window.addEventListener("pagehide", flush);
  }
  let installed = true;
  return () => {
    if (!installed) {
      return;
    }
    installed = false;
    users -= 1;
    if (users === 0) {
      window.removeEventListener("error", onError);
      window.removeEventListener("unhandledrejection", onRejection);
      window.removeEventListener("pagehide", flush);
      flush();
    }
  };
}

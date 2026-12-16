import { invoke } from "@tauri-apps/api/core";

export const LOCAL_ENGINE_MACHINE_ID = "local-engine";
/** Sent by the app when the background engine settles after a start or
 *  restart (must match `LOCAL_ENGINE_STATUS_EVENT` in local_engine.rs). */
export const LOCAL_ENGINE_STATUS_EVENT = "monocode:local-engine-status";

export const LOCAL_ENGINE_STATES = [
  "off",
  "starting",
  "running",
  "failed",
] as const;

export type LocalEngineState = (typeof LOCAL_ENGINE_STATES)[number];

export type LocalEngineStatus = {
  state: LocalEngineState;
  port?: number;
  error?: string;
  machineId: string;
};

function isLocalEngineState(value: unknown): value is LocalEngineState {
  return (
    typeof value === "string" &&
    LOCAL_ENGINE_STATES.some((state) => state === value)
  );
}

export function requireLocalEngineStatus(value: unknown): LocalEngineStatus {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Invalid local engine status reply");
  }
  const record = value as Record<string, unknown>;
  if (!isLocalEngineState(record.state)) {
    throw new Error("Invalid local engine state in reply");
  }
  if (typeof record.machineId !== "string" || record.machineId.length === 0) {
    throw new Error("Invalid local engine machineId in reply");
  }
  let port: number | undefined;
  if (record.port !== undefined && record.port !== null) {
    if (
      typeof record.port !== "number" ||
      !Number.isInteger(record.port) ||
      record.port < 1 ||
      record.port > 65535
    ) {
      throw new Error("Invalid local engine port in reply");
    }
    port = record.port;
  }
  let error: string | undefined;
  if (record.error !== undefined && record.error !== null) {
    if (typeof record.error !== "string") {
      throw new Error("Invalid local engine error in reply");
    }
    error = record.error;
  }
  return {
    state: record.state,
    ...(port !== undefined ? { port } : {}),
    ...(error !== undefined ? { error } : {}),
    machineId: record.machineId,
  };
}

export async function localEngineStatus(): Promise<LocalEngineStatus> {
  return requireLocalEngineStatus(await invoke("local_engine_status"));
}

export async function restartLocalEngine(): Promise<LocalEngineStatus> {
  return requireLocalEngineStatus(await invoke("local_engine_restart"));
}

/** True for the background engine this app runs on this Mac. */
export function isLocalEngineMachine(machineId: string): boolean {
  return machineId === LOCAL_ENGINE_MACHINE_ID;
}

/**
 * Banner text while a machine's link is down. The local engine has no host
 * or SSH tunnel to check: the app restarts it on its own.
 */
export function offlineNotice(
  machineId: string,
  machineName: string,
  waiting: boolean,
  error: string | undefined,
): { text: string; detail?: string } {
  if (isLocalEngineMachine(machineId)) {
    return {
      text: waiting
        ? "Waiting to send: the local engine stopped and is restarting. Your message will send when it’s back."
        : "The local engine stopped. Restarting it…",
    };
  }
  return {
    text: waiting
      ? `Waiting to send: ${machineName} is offline. Your message will send when it’s back.`
      : `${machineName} is offline.`,
    detail: error,
  };
}

/** Banner text once the engine is back after `phrase` (e.g. "crashed and restarted"). */
export function restartNotice(
  machineId: string,
  machineName: string,
  phrase: string,
  at: string,
): string {
  if (isLocalEngineMachine(machineId)) {
    return phrase === "crashed and restarted"
      ? `The local engine stopped unexpectedly and restarted${at}.`
      : `The local engine ${phrase}${at}.`;
  }
  return `${machineName} host ${phrase}${at}.`;
}

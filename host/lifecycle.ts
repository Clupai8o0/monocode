import { generateKeyPairSync, sign } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { recordHostStop } from "./boot";

export type StopReason = "stopped" | "update";

// Only this launch can prove it owns the listener. The signing key stays in memory.
export function engineIdentity() {
  const { publicKey, privateKey } = generateKeyPairSync("ed25519");
  return {
    publicKey: publicKey.export({ format: "jwk" }).x,
    proof(challenge: string | string[] | undefined) {
      if (typeof challenge !== "string" || !/^[a-f0-9]{32}$/.test(challenge)) return;
      return sign(null, Buffer.from(challenge), privateKey).toString("base64url");
    },
  };
}

export function parseStopReason(reason: unknown = "stopped"): StopReason {
  if (reason !== "stopped" && reason !== "update") {
    throw new Error("Invalid stop reason; use stopped or update");
  }
  return reason;
}

export async function requestLifecycle(
  state: { port: number; secret: string },
  action: "status" | "stop",
  reason: StopReason = "stopped",
): Promise<void> {
  const response = await fetch(`http://127.0.0.1:${state.port}/lifecycle`, {
    method: "POST",
    headers: {
      Authorization: `Bearer ${state.secret}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({ action, ...(action === "stop" ? { reason } : {}) }),
    signal: AbortSignal.timeout(5_000),
  });
  if (!response.ok) {
    throw new Error("Could not verify the running host");
  }
}

export async function waitForHostStop(
  directory: string,
  reason: StopReason,
  wait = () => new Promise<void>((resolve) => setTimeout(resolve, 100)),
): Promise<void> {
  const statePath = join(directory, "running.json");
  for (let i = 0; i < 200 && existsSync(statePath); i++) {
    await wait();
  }
  if (existsSync(statePath)) {
    throw new Error("The host is still running; could not record its stop");
  }
  // Hosts predating the boot record ignore the reason in the lifecycle body.
  if (!existsSync(join(directory, "last-stop.json"))) {
    recordHostStop(directory, reason);
  }
}

import { createPublicKey, generateKeyPairSync, randomBytes, sign, verify } from "node:crypto";
import { existsSync } from "node:fs";
import { Agent, get, request, type IncomingMessage } from "node:http";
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

type RunningHost = { port: number; secret: string; enginePublicKey?: string };

export async function requestLifecycle(
  state: RunningHost,
  action: "status" | "stop",
  reason: StopReason = "stopped",
): Promise<void> {
  await askHost(state, { action, ...(action === "stop" ? { reason } : {}) });
}

/** Asks the running engine something only this user's own commands may ask. */
export async function askHost(state: RunningHost, body: { action: string } & Record<string, unknown>): Promise<string> {
  const invalid = new Error("Could not verify the running host");
  if (!state.enginePublicKey || !/^[\w-]{43}$/.test(state.enginePublicKey) ||
    !Number.isInteger(state.port) || state.port < 1 || state.port > 65535) throw invalid;
  const key = createPublicKey({
    format: "jwk", key: { kty: "OKP", crv: "Ed25519", x: state.enginePublicKey },
  });
  const nonce = randomBytes(16).toString("hex");
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  const options = {
    host: "127.0.0.1", port: state.port, path: "/lifecycle", agent, signal: AbortSignal.timeout(5_000),
  };
  try {
    const challenge = await new Promise<IncomingMessage>((resolve, reject) => {
      get({ ...options, headers: { "X-MonoCode-Challenge": nonce } }, resolve).on("error", reject);
    });
    const socket = challenge.socket;
    if (challenge.statusCode !== 200) throw invalid;
    let proof = "";
    for await (const chunk of challenge) {
      if (proof.length + chunk.length > 86) throw invalid;
      proof += chunk.toString("latin1");
    }
    if (!/^[\w-]{86}$/.test(proof) || !verify(null, Buffer.from(nonce), key, Buffer.from(proof, "base64url"))) {
      throw invalid;
    }
    // A reconnect could reach a different listener. Only write on the socket that proved its identity.
    return await new Promise<string>((resolve, reject) => {
      const post = request({ ...options, method: "POST" }, (response) => {
        let answer = "";
        response.setEncoding("utf8");
        response.on("data", (chunk: string) => {
          answer += chunk;
        });
        response.on("error", reject);
        response.on("end", () => {
          if (response.statusCode === 200) resolve(answer);
          else reject(invalid);
        });
      });
      post.on("error", reject);
      post.once("socket", (assigned) => {
        if (assigned !== socket || !state.secret || !/^[\w-]+$/.test(state.secret)) {
          post.destroy(invalid);
          return;
        }
        post.setHeader("Authorization", `Bearer ${state.secret}`);
        post.setHeader("Content-Type", "application/json");
        post.end(JSON.stringify(body));
      });
    });
  } finally {
    agent.destroy();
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

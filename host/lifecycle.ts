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

/**
 * Asks the running engine something only this user's own commands may ask.
 * `sent` is called once the question itself is written. A failure before then
 * means the engine never had it.
 */
export async function askHost(
  state: RunningHost,
  body: { action: string } & Record<string, unknown>,
  sent?: () => void,
): Promise<string> {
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
        sent?.();
      });
    });
  } finally {
    agent.destroy();
  }
}

const processAlive = (pid: unknown) => {
  if (typeof pid !== "number" || !Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // No permission to signal it still means it is there.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
};

export type IdleStop = "stopping" | "busy" | "unsure" | "lost" | "gone";
/** What `service uninstall --only-if-idle` exits with when it leaves the engine running. */
export const HOST_BUSY_EXIT = 75;
export const HOST_UNSURE_EXIT = 76;
/**
 * How long an engine may still act on an idle stop. It is shorter than the
 * wait for its answer, so a stop that sat unread is not carried out after the
 * asker gave up and reported the engine as left running.
 */
export const IDLE_STOP_WINDOW_MS = 3_000;

/** Whether an idle stop that says it is good until `before` may still be carried out. */
export const idleStopInTime = (before: unknown, now = Date.now()): boolean =>
  typeof before === "number" && Number.isFinite(before) && now <= before;

/**
 * Stops the engine only if no turn is running. The engine decides and stops
 * taking commands in one step, so a turn cannot start in between.
 * - "busy": turns are running; nothing was stopped.
 * - "unsure": it is alive but did not answer the question (an engine from
 *   before it, or one too loaded to reply), the stop never left, or it said
 *   the stop came too late; nothing was stopped.
 * - "lost": the stop was sent and no answer came back, so it may be stopping.
 * - "gone": there is no engine to stop.
 */
export async function stopIfIdle(
  state: RunningHost & { pid?: unknown },
  reason: StopReason,
  ask: typeof askHost = askHost,
  alive: (pid: unknown) => boolean = processAlive,
  now: () => number = Date.now,
): Promise<IdleStop> {
  type Answer = { busy?: unknown; stopping?: unknown; idleStop?: unknown; late?: unknown };
  const answer = (text: string) => JSON.parse(text) as Answer | null;
  const count = (value: unknown) =>
    typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined;
  // An engine that does not know `ifIdle` would stop on it whatever it is
  // doing, so it is only sent to one that says it honours it.
  const first = await ask(state, { action: "busy" }).then(answer).catch(() => undefined);
  const turns = count(first?.busy);
  if (turns === undefined) return first === undefined && !alive(state.pid) ? "gone" : "unsure";
  if (first?.idleStop !== true) return "unsure";
  if (turns > 0) return "busy";
  let sent = false;
  const stopped = await ask(state, {
    action: "stop", reason, ifIdle: true, before: now() + IDLE_STOP_WINDOW_MS,
  }, () => {
    sent = true;
  })
    .then(answer)
    .catch(() => undefined);
  if (stopped?.stopping === true) return "stopping";
  const still = count(stopped?.busy);
  if (still !== undefined) return still > 0 ? "busy" : "unsure";
  // A stop the engine never had, or refused as too late, was not carried out.
  return !sent || stopped?.late === true ? "unsure" : "lost";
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

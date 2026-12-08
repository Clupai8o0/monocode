import { createServer, type Socket } from "node:net";
import { APP_TURN_INACTIVE, type ControlGrants, type ControlNamespace } from "./control-grants";

export type ControlCall = {
  sessionId: string;
  namespace: ControlNamespace;
  action: string;
  input: Record<string, unknown>;
  requestId: string;
};
const TIMED_OUT = "Control request timed out. Retry with the same request ID.";
const LIMIT = 262_144;

export async function startControlServer(
  grants: ControlGrants,
  handler: (call: ControlCall, signal: AbortSignal) => Promise<unknown>,
): Promise<{ endpoint: string; close(): Promise<void> }> {
  const sockets = new Set<Socket>();
  const queued: Socket[] = [];
  const queueTimers = new Map<Socket, ReturnType<typeof setTimeout>>();
  let active = 0;
  let pending = 0;
  let closing = false;

  function serve(socket: Socket): void {
    clearTimeout(queueTimers.get(socket));
    queueTimers.delete(socket);
    active++;
    let buffer = Buffer.alloc(0);
    let processing = false;
    let finished = false;
    let released = false;
    const controller = new AbortController();
    let timer = setTimeout(() => reply({ ok: false, error: TIMED_OUT }), 3_000);
    const release = () => {
      if (released) {
        return;
      }
      released = true;
      controller.abort(new Error("Control connection closed"));
      clearTimeout(timer);
      active--;
      const next = queued.shift();
      if (next && !closing) {
        serve(next);
      }
    };
    const reply = (value: unknown) => {
      if (finished) {
        return;
      }
      const payload = `${JSON.stringify(value)}\n`;
      finished = true;
      clearTimeout(timer);
      timer = setTimeout(() => socket.destroy(), 3_000);
      socket.end(payload, () => socket.destroy());
    };
    const fail = (reason: unknown) => {
      const error = reason instanceof Error ? reason.message : String(reason);
      reply({ ok: false, error, ...(error === APP_TURN_INACTIVE ? { retryable: false } : {}) });
    };
    const parse = () => {
      if (processing || finished) {
        return;
      }
      processing = true;
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(new Error(TIMED_OUT)), 30_000);
      void (async () => {
        let value: Record<string, unknown>;
        try {
          value = JSON.parse(new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(buffer));
          if (!value || typeof value !== "object" || Array.isArray(value) ||
            !Object.hasOwn(value, "input") ||
            !["token", "namespace", "action", "requestId"].every((key) => typeof value[key] === "string")) {
            throw new Error("Invalid control request");
          }
        } catch (error) {
          throw new Error("Invalid control request", { cause: error });
        }
        if (!value.input || typeof value.input !== "object" || Array.isArray(value.input) ||
          !value.requestId || Buffer.byteLength(value.requestId as string) > 128) {
          throw new Error("Invalid input or request ID");
        }
        const sessionId = grants.resolve(value.namespace as string, value.token as string);
        if (pending >= 24) {
          throw new Error("Too many pending control requests");
        }
        pending++;
        let abort: (() => void) | undefined;
        try {
          const work = handler({
            sessionId, namespace: value.namespace as ControlNamespace,
            action: value.action as string, input: value.input as Record<string, unknown>,
            requestId: value.requestId as string,
          }, controller.signal);
          const result = await Promise.race([
            work,
            new Promise<never>((_resolve, reject) => {
              abort = () => reject(controller.signal.reason);
              controller.signal.addEventListener("abort", abort, { once: true });
              if (controller.signal.aborted) {
                abort();
              }
            }),
          ]);
          reply({ ok: true, result: result ?? null });
        } finally {
          if (abort) {
            controller.signal.removeEventListener("abort", abort);
          }
          pending--;
        }
      })().catch(fail);
    };
    socket.on("data", (chunk: Buffer) => {
      if (processing || finished) {
        return;
      }
      const newline = chunk.indexOf(10);
      const piece = newline < 0 ? chunk : chunk.subarray(0, newline + 1);
      if (buffer.length + piece.length > LIMIT) {
        fail(new Error("Request exceeds 256 KiB"));
        return;
      }
      buffer = Buffer.concat([buffer, piece]);
      if (newline >= 0) {
        parse();
      }
    });
    socket.once("end", parse);
    socket.once("close", release);
    socket.resume();
  }

  const server = createServer({ allowHalfOpen: true }, (socket) => {
    sockets.add(socket);
    socket.on("error", () => socket.destroy()); // Disconnects have no engine side effect.
    socket.once("close", () => {
      sockets.delete(socket);
      clearTimeout(queueTimers.get(socket));
      queueTimers.delete(socket);
      const index = queued.indexOf(socket);
      if (index >= 0) {
        queued.splice(index, 1);
      }
    });
    if (active < 8) {
      serve(socket);
    } else if (queued.length < 24) {
      socket.pause();
      queued.push(socket);
      queueTimers.set(socket, setTimeout(() => socket.destroy(), 3_000));
    } else {
      queueTimers.set(socket, setTimeout(() => socket.destroy(), 3_000));
      socket.end(`${JSON.stringify({ ok: false, error: "Too many pending control requests" })}\n`, () => socket.destroy());
    }
  });
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("Control service unavailable");
  }
  return {
    endpoint: `127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve, reject) => {
      closing = true;
      queued.length = 0;
      for (const socket of sockets) {
        socket.destroy();
      }
      server.close((error) => error ? reject(error) : resolve());
    }),
  };
}

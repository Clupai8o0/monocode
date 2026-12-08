import { connect } from "node:net";

/** The native control CLI sends one JSON line and reads one response. */
export function request(endpoint: string, payload: unknown, raw = false): Promise<any> {
  const [host, port] = endpoint.split(":");
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port: Number(port) });
    let response = "";
    socket.setTimeout(38_000, () => socket.destroy(new Error("CLI timed out")));
    socket.on("error", reject);
    socket.on("data", (chunk) => { response += String(chunk); });
    socket.on("end", () => {
      try {
        resolve(JSON.parse(response));
      } catch (error) {
        reject(error);
      }
    });
    socket.on("connect", () => socket.end(raw ? String(payload) : `${JSON.stringify(payload)}\n`));
  });
}

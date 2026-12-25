import * as esbuild from "esbuild";
import { Miniflare } from "miniflare";

export async function startRelay(options?: { joinKey?: string }): Promise<{ url: string; stop(): Promise<void> }> {
  const entry = new URL("../src/index.ts", import.meta.url);
  const built = await esbuild.build({
    absWorkingDir: new URL("..", import.meta.url).pathname,
    entryPoints: [entry.pathname],
    bundle: true,
    format: "esm",
    platform: "neutral",
    target: "es2022",
    write: false,
    external: ["cloudflare:workers"],
    logLevel: "silent",
  });
  const file = built.outputFiles[0];
  if (file === undefined) {
    throw new Error("esbuild produced no bundle");
  }
  const joinKey = options?.joinKey;
  const mf = new Miniflare({
    host: "127.0.0.1",
    port: 0,
    logRequests: false,
    enableDevRegistry: false,
    workers: [
      {
        config: {
          name: "monocode-relay",
          compatibilityDate: "2026-12-23",
          manifest: {
            mainModule: "index.js",
            modules: {
              "index.js": { type: "esm", contents: file.text },
            },
          },
          env: {
            ROOMS: {
              type: "durable-object",
              worker: "monocode-relay",
              exportName: "Room",
            },
            CONNECTS: {
              type: "rate-limit",
              namespace: "1",
              simple: { limit: 60, period: 60 },
            },
            ...(joinKey !== undefined && joinKey.length > 0
              ? { JOIN_KEY: { type: "text" as const, value: joinKey } }
              : {}),
          },
          exports: {
            Room: { type: "durable-object", storage: "sqlite" },
          },
        },
        dev: { stripCfConnectingIp: false },
      },
    ],
  });
  const ready = await mf.ready;
  return {
    url: `http://127.0.0.1:${ready.port}`,
    stop(): Promise<void> {
      return mf.dispose();
    },
  };
}

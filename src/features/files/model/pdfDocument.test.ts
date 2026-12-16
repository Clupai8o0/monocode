import { afterEach, describe, expect, it, vi } from "vitest";
import { openPdf } from "./pdfDocument";

const getDocument = vi.hoisted(() => vi.fn());
vi.mock("pdfjs-dist", () => ({ GlobalWorkerOptions: {}, getDocument }));

describe("openPdf", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    getDocument.mockClear();
  });

  it("points the worker at both local JavaScript image decoders with WASM off", async () => {
    await openPdf(new Uint8Array());
    const [options] = getDocument.mock.calls[0];
    expect(options.useWasm).toBe(false);
    expect(options.wasmUrl).toMatch(/^\/[^/].*\/$/);
    const load = async (name: string) => {
      const url = `${options.wasmUrl}${name}_nowasm_fallback.js`;
      const decoder = await import(/* @vite-ignore */ url);
      return decoder.default();
    };
    const fax = await load("jbig2");
    // Eight vertical-zero codes encode eight white rows in Group 4.
    const address = fax._malloc(1);
    try {
      fax.writeArrayToMemory(new Uint8Array([0xff]), address);
      fax._ccitt_decode(address, 1, 8, 8, -1, 0, 0, 0, 8, 8);
      expect(fax.imageData).toEqual(new Uint8Array(8).fill(0xff));
    } finally {
      fax._free(address);
    }
    expect(fax._jbig2_decode).toBeTypeOf("function");
    expect((await load("openjpeg"))._jp2_decode).toBeTypeOf("function");
  });

  it("emits the original decoder filenames at the production worker URL", async () => {
    vi.stubEnv("DEV", false);
    await openPdf(new Uint8Array());
    const [{ wasmUrl }] = getDocument.mock.calls[0];
    const { default: config } = await import("../../../../vite.config");
    const { plugins } = await config({ command: "build", mode: "production" });
    const decoders = plugins?.find(
      (plugin) => plugin && "name" in plugin && plugin.name === "pdfjs-decoders",
    ) as { buildStart(): void };
    const emitFile = vi.fn();
    decoders.buildStart.call({ emitFile });
    expect(emitFile.mock.calls.map(([asset]) => `/${asset.fileName}`)).toEqual([
      `${wasmUrl}jbig2_nowasm_fallback.js`,
      `${wasmUrl}openjpeg_nowasm_fallback.js`,
    ]);
  });
});

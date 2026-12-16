import type * as PdfJs from "pdfjs-dist";

let loading: Promise<typeof PdfJs> | null = null;

/**
 * Load pdf.js on first use, so the app does not pay for it at startup.
 *
 * The worker and its image decoders are same-origin modules, which the app
 * CSP already allows (`script-src 'self'`).
 */
export function loadPdfJs(): Promise<typeof PdfJs> {
  loading ??= Promise.all([
    import("pdfjs-dist"),
    import("pdfjs-dist/build/pdf.worker.min.mjs?url"),
  ]).then(
    ([pdfjs, worker]) => {
      pdfjs.GlobalWorkerOptions.workerSrc = worker.default;
      return pdfjs;
    },
    (cause: unknown) => {
      loading = null;
      throw cause;
    },
  );
  return loading;
}

/**
 * Open PDF bytes for canvas rendering.
 *
 * With WASM disabled by CSP, pdf.js still uses wasmUrl to import its JS
 * decoders for CCITT, JBIG2 and JPEG 2000. Vite copies them to /pdfjs/ on build.
 * Fonts a PDF does not embed fall back to system fonts.
 */
export async function openPdf(
  bytes: Uint8Array,
): Promise<PdfJs.PDFDocumentLoadingTask> {
  const pdfjs = await loadPdfJs();
  return pdfjs.getDocument({
    data: bytes,
    useWasm: false,
    wasmUrl: import.meta.env.DEV ? "/node_modules/pdfjs-dist/wasm/" : "/pdfjs/",
    enableXfa: false,
    useSystemFonts: true,
    // Font faces stay on: turning them off drew page 1 in 2.3 s instead of
    // 0.5 s. The app CSP refuses their blob: URLs, so the canvas uses the
    // fallback pdf.js picks and the selectable text uses system fonts.
    disableFontFace: false,
  });
}

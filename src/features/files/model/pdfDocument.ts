import type * as PdfJs from "pdfjs-dist";

let loading: Promise<typeof PdfJs> | null = null;

/**
 * Load pdf.js on first use, so the app does not pay for it at startup.
 *
 * The worker is a same-origin module file, which the app CSP already allows
 * (`script-src 'self'`). Nothing else is fetched: see `openPdf`.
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
 * The CSP forbids fetch, wasm and eval, so pdf.js is told not to fetch its
 * decoders or font data and not to use wasm (v6 no longer uses eval). Fonts a PDF does not
 * embed fall back to system fonts.
 */
export async function openPdf(
  bytes: Uint8Array,
): Promise<PdfJs.PDFDocumentLoadingTask> {
  const pdfjs = await loadPdfJs();
  return pdfjs.getDocument({
    data: bytes,
    useWasm: false,
    enableXfa: false,
    useSystemFonts: true,
    // Font faces stay on: turning them off drew page 1 in 2.3 s instead of
    // 0.5 s. The app CSP refuses their blob: URLs, so the canvas uses the
    // fallback pdf.js picks and the selectable text uses system fonts.
    disableFontFace: false,
  });
}

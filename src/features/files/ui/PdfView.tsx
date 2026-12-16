import { useCallback, useEffect, useRef, useState } from "react";
import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  PDFPageProxy,
  RenderTask,
  TextLayer,
} from "pdfjs-dist";
import { AlertCircle, Minus, Plus, RotateCcw } from "../../../shared/ui/icons";
import { formatFileSize } from "../model/filePreview";
import { watchFile } from "../model/fileWatch";
import {
  basename,
  openPathWithDefaultApp,
  readBinaryFile,
  REMOTE_PATH_PREFIX,
} from "../../../platform/tauri/fs";
import { displayPath } from "../../../shared/lib/paths";
import { claimTrackpadMagnify } from "../../../platform/tauri/trackpadZoom";
import { resolveZoomKeybinding } from "../../settings/model/zoomKeybinding";
import { loadPdfJs, openPdf } from "../model/pdfDocument";
import "./pdfTextLayer.css";

const MIN_ZOOM = 0.25;
const MAX_ZOOM = 5;
const ZOOM_STEP = 1.25;
const PAGE_GAP = 12;
const PADDING = 16;
const FALLBACK_SIZE: PageSize = { width: 612, height: 792 };
const CARD_BTN =
  "flex h-7 items-center gap-1.5 rounded-md bg-content/10 px-2.5 text-[12px] text-content hover:bg-content/15";
const ZOOM_BTN =
  "grid size-5 place-items-center rounded hover:bg-content/10 hover:text-content";

type PageSize = { width: number; height: number };

type LoadState =
  | { status: "loading" }
  | {
      status: "ready";
      doc: PDFDocumentProxy;
      pageCount: number;
      defaultSize: PageSize;
      size: number;
    }
  | { status: "error"; message: string };

/**
 * Read-only page-by-page PDF preview. Pages draw onto canvases via pdf.js so
 * the PDF never becomes a document in the webview. A reload keeps the current
 * pages up until the new version is ready.
 */
export function PdfView({
  path,
  cwd,
  visible,
}: {
  path: string;
  cwd: string;
  visible: boolean;
}) {
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadKey, setReloadKey] = useState(0);
  const shown = useRef<{ path: string; task: PDFDocumentLoadingTask } | null>(
    null,
  );
  const retiring = useRef<{ id: number; task: PDFDocumentLoadingTask } | null>(
    null,
  );
  const visibleRef = useRef(visible);
  visibleRef.current = visible;
  const pendingReloadRef = useRef(false);
  const reload = useCallback(() => setReloadKey((value) => value + 1), []);

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | null = null;
    pendingReloadRef.current = false;
    const keepShown = shown.current?.path === path;
    if (!keepShown) {
      void shown.current?.task.destroy();
      shown.current = null;
      setState({ status: "loading" });
    }

    (async () => {
      const bytes = await readBinaryFile(path);
      // pdf.js transfers (detaches) the buffer, so measure it first.
      const byteLength = bytes.byteLength;
      if (cancelled) return;
      task = await openPdf(bytes);
      if (cancelled) {
        void task.destroy();
        return;
      }
      const doc = await task.promise;
      if (cancelled) return;
      const firstPage = doc.numPages > 0 ? await doc.getPage(1) : null;
      if (cancelled) return;
      const vp = firstPage?.getViewport({ scale: 1 });
      const defaultSize = vp
        ? { width: vp.width, height: vp.height }
        : FALLBACK_SIZE;
      const previous = shown.current;
      shown.current = { path, task };
      setState({
        status: "ready",
        doc,
        pageCount: doc.numPages,
        defaultSize,
        size: byteLength,
      });
      // Let in-flight page draws from the old document settle before destroying.
      if (previous) {
        if (retiring.current) {
          window.clearTimeout(retiring.current.id);
          void retiring.current.task.destroy();
        }
        const id = window.setTimeout(() => {
          if (retiring.current?.id === id) retiring.current = null;
          void previous.task.destroy();
        }, 1000);
        retiring.current = { id, task: previous.task };
      }
    })().catch((cause: unknown) => {
      if (task && task !== shown.current?.task) {
        void task.destroy();
        task = null;
      }
      if (cancelled || (keepShown && shown.current)) return;
      setState({
        status: "error",
        message: cause instanceof Error ? cause.message : String(cause),
      });
    });

    return () => {
      cancelled = true;
      if (task && task !== shown.current?.task) void task.destroy();
    };
  }, [path, reloadKey]);

  useEffect(
    () => () => {
      if (retiring.current) {
        window.clearTimeout(retiring.current.id);
        void retiring.current.task.destroy();
        retiring.current = null;
      }
      void shown.current?.task.destroy();
      shown.current = null;
    },
    [],
  );

  useEffect(() => {
    let timer = 0;
    const stop = watchFile(path, () => {
      window.clearTimeout(timer);
      if (!visibleRef.current) {
        pendingReloadRef.current = true;
        return;
      }
      timer = window.setTimeout(() => {
        if (visibleRef.current) reload();
        else pendingReloadRef.current = true;
      }, 50);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [path, reload]);

  useEffect(() => {
    if (visible && pendingReloadRef.current) {
      pendingReloadRef.current = false;
      reload();
    }
  }, [visible, reload]);

  if (state.status === "loading") {
    return (
      <div className="grid h-full place-items-center text-[12px] text-content/45">
        Opening {basename(path)}…
      </div>
    );
  }

  if (state.status === "error") {
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="max-w-md text-center">
          <AlertCircle className="mx-auto mb-3 size-5 text-red-400" />
          <p className="text-[13px] text-content">
            Couldn’t open {basename(path)}
          </p>
          <p className="mt-1 text-[12px] leading-5 text-content/50">
            {state.message}
          </p>
          <p className="mt-1 truncate font-mono text-[11px] text-content/35">
            {displayPath(path, cwd)}
          </p>
          <div className="mt-4 flex items-center justify-center gap-2">
            <button type="button" onClick={reload} className={CARD_BTN}>
              <RotateCcw className="size-3" strokeWidth={1.75} />
              Retry
            </button>
            {path.startsWith(REMOTE_PATH_PREFIX) ? null : (
              <button
                type="button"
                onClick={() =>
                  void openPathWithDefaultApp(path).catch(() => {})
                }
                className={CARD_BTN}
              >
                Open externally
              </button>
            )}
          </div>
        </div>
      </div>
    );
  }

  return (
    <PdfPages
      path={path}
      doc={state.doc}
      pageCount={state.pageCount}
      defaultSize={state.defaultSize}
      size={state.size}
      visible={visible}
    />
  );
}

type PagesProps = {
  path: string;
  doc: PDFDocumentProxy;
  pageCount: number;
  defaultSize: PageSize;
  size: number;
  visible: boolean;
};

function PdfPages({
  path,
  doc,
  pageCount,
  defaultSize,
  size,
  visible,
}: PagesProps) {
  const [zoom, setZoom] = useState(1);
  const [paneWidth, setPaneWidth] = useState(0);
  const [hovered, setHovered] = useState(false);
  const [currentPage, setCurrentPage] = useState(1);
  const [sizes, setSizes] = useState<Map<number, PageSize>>(() => new Map());
  const scrollerRef = useRef<HTMLDivElement>(null);
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pixelRatio = useDevicePixelRatio();

  useEffect(
    () => setSizes((current) => (current.size ? new Map() : current)),
    [doc],
  );

  const reportSize = useCallback(
    (pageNumber: number, next: PageSize) => {
      setSizes((current) => {
        const prev = current.get(pageNumber) ?? defaultSize;
        if (prev.width === next.width && prev.height === next.height)
          return current;
        const updated = new Map(current);
        updated.set(pageNumber, next);
        return updated;
      });
    },
    [defaultSize],
  );

  let widest = defaultSize.width;
  for (const entry of sizes.values()) {
    if (entry.width > widest) widest = entry.width;
  }
  const available =
    paneWidth > PADDING * 2 ? paneWidth - PADDING * 2 : paneWidth;
  const scale = paneWidth > 0 && widest > 0 ? (available / widest) * zoom : 0;
  const displayScale = scale > 0 ? scale : 1;

  const changeZoom = useCallback((next: number) => {
    const scroller = scrollerRef.current;
    const clamped = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, next));
    if (scroller && clamped !== zoomRef.current) {
      const ratio = clamped / zoomRef.current;
      const { scrollTop: top, scrollLeft: left } = scroller;
      requestAnimationFrame(() => {
        scroller.scrollTop = top * ratio;
        scroller.scrollLeft = left * ratio;
      });
    }
    setZoom(clamped);
  }, []);

  useEffect(() => {
    const scroller = scrollerRef.current;
    if (!scroller) return;
    if (scroller.clientWidth > 0) setPaneWidth(scroller.clientWidth);
    const observer = new ResizeObserver(([entry]) => {
      if (entry && entry.contentRect.width > 0)
        setPaneWidth(entry.contentRect.width);
    });
    const onWheel = (event: WheelEvent) => {
      if (!event.ctrlKey && !event.metaKey) return;
      event.preventDefault();
      const unit = event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
      changeZoom(zoomRef.current * Math.exp(-event.deltaY * unit * 0.01));
    };
    observer.observe(scroller);
    scroller.addEventListener("wheel", onWheel, { passive: false });
    return () => {
      observer.disconnect();
      scroller.removeEventListener("wheel", onWheel);
    };
  }, [changeZoom]);

  useEffect(() => {
    if (!hovered || !visible) return;
    const release = claimTrackpadMagnify((delta) =>
      changeZoom(zoomRef.current * (1 + delta)),
    );
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveZoomKeybinding(event);
      if (!action) return;
      event.preventDefault();
      event.stopPropagation();
      if (action === "zoom-reset") changeZoom(1);
      else
        changeZoom(
          action === "zoom-in"
            ? zoomRef.current * ZOOM_STEP
            : zoomRef.current / ZOOM_STEP,
        );
    };
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      release();
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [hovered, visible, changeZoom]);

  const onScroll = useCallback(() => {
    const scroller = scrollerRef.current;
    if (!scroller || scale <= 0) return;
    const middle = scroller.scrollTop + scroller.clientHeight / 2;
    let top = PADDING;
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber += 1) {
      top += (sizes.get(pageNumber) ?? defaultSize).height * scale + PAGE_GAP;
      if (top > middle) {
        setCurrentPage(pageNumber);
        return;
      }
    }
    setCurrentPage(Math.max(1, pageCount));
  }, [pageCount, sizes, defaultSize, scale]);

  const shownPage = pageCount === 0 ? 0 : Math.min(currentPage, pageCount);

  return (
    <div
      className="flex h-full min-h-0 flex-col"
      data-image-zoom={hovered && visible ? "" : undefined}
      onPointerEnter={() => setHovered(true)}
      onPointerLeave={() => setHovered(false)}
    >
      <div
        ref={scrollerRef}
        data-pdf-view=""
        onScroll={onScroll}
        className="min-h-0 flex-1 overflow-auto overscroll-contain bg-content/5"
        aria-label={`PDF preview: ${basename(path)}`}
      >
        <div
          className="mx-auto flex w-max min-w-full flex-col items-center"
          style={{ padding: PADDING, gap: PAGE_GAP }}
        >
          {Array.from({ length: pageCount }, (_, index) => {
            const number = index + 1;
            const pageSize = sizes.get(number) ?? defaultSize;
            return (
              <PdfPage
                key={number}
                doc={doc}
                number={number}
                width={pageSize.width * displayScale}
                height={pageSize.height * displayScale}
                scale={scale}
                pixelRatio={pixelRatio}
                visible={visible}
                root={scrollerRef}
                onMeasure={reportSize}
              />
            );
          })}
        </div>
      </div>
      <footer className="flex h-8 shrink-0 items-center gap-3 border-t border-stroke px-3 text-[11px] text-content/50">
        <span className="tabular-nums">
          {shownPage} / {pageCount}
        </span>
        <span className="tabular-nums">{formatFileSize(size)}</span>
        <span>PDF</span>
        <span className="flex-1" />
        {path.startsWith(REMOTE_PATH_PREFIX) ? null : (
          <button
            type="button"
            onClick={() => void openPathWithDefaultApp(path).catch(() => {})}
            className="rounded px-1 hover:text-content"
          >
            Open externally
          </button>
        )}
        <button
          type="button"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => changeZoom(zoom / ZOOM_STEP)}
          className={ZOOM_BTN}
        >
          <Minus className="size-3" strokeWidth={1.75} />
        </button>
        <button
          type="button"
          title="Fit width"
          onClick={() => changeZoom(1)}
          className="w-11 rounded text-center tabular-nums hover:text-content"
        >
          {zoom === 1 ? "Fit" : `${Math.round(zoom * 100)}%`}
        </button>
        <button
          type="button"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => changeZoom(zoom * ZOOM_STEP)}
          className={ZOOM_BTN}
        >
          <Plus className="size-3" strokeWidth={1.75} />
        </button>
      </footer>
    </div>
  );
}

type PageProps = {
  doc: PDFDocumentProxy;
  number: number;
  width: number;
  height: number;
  scale: number;
  pixelRatio: number;
  visible: boolean;
  root: React.RefObject<HTMLDivElement | null>;
  onMeasure: (pageNumber: number, size: PageSize) => void;
};

/** One page: a sized placeholder that draws itself once scrolled near. */
function PdfPage({
  doc,
  number,
  width,
  height,
  scale,
  pixelRatio,
  visible,
  root,
  onMeasure,
}: PageProps) {
  const boxRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const pageRef = useRef<PDFPageProxy | null>(null);
  const drawnRef = useRef<{
    doc: PDFDocumentProxy;
    scale: number;
    pixelRatio: number;
  } | null>(null);
  const [near, setNear] = useState(false);
  const [rendered, setRendered] = useState(false);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!visible || !boxRef.current) {
      setNear(false);
      return;
    }
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry) setNear(entry.isIntersecting);
      },
      { root: root.current, rootMargin: "800px 0px" },
    );
    observer.observe(boxRef.current);
    return () => observer.disconnect();
  }, [root, visible]);

  useEffect(() => {
    const canvas = canvasRef.current;
    const clearDrawing = () => {
      pageRef.current?.cleanup();
      pageRef.current = null;
      if (canvas) {
        canvas.width = 0;
        canvas.height = 0;
      }
      textRef.current?.replaceChildren();
      drawnRef.current = null;
      setRendered(false);
    };
    const drawn = drawnRef.current;
    if (!visible || !near) {
      // Release decoded images too, even if the draw was cancelled mid-render.
      if (pageRef.current || (canvas && canvas.width > 0)) {
        clearDrawing();
        setFailed(false);
      }
      return;
    }
    if (!canvas || scale <= 0) return;
    if (
      drawn &&
      drawn.doc === doc &&
      drawn.scale === scale &&
      drawn.pixelRatio === pixelRatio
    )
      return;

    let cancelled = false;
    let task: RenderTask | null = null;
    let textLayer: TextLayer | null = null;
    // First draw right away; redraws (zoom, resize) wait for the gesture to settle.
    const timer = window.setTimeout(async () => {
      try {
        const page = await doc.getPage(number);
        if (cancelled) return;
        pageRef.current = page;
        const base = page.getViewport({ scale: 1 });
        onMeasure(number, { width: base.width, height: base.height });
        const viewport = page.getViewport({ scale: scale * pixelRatio });
        const target = document.createElement("canvas");
        target.width = Math.floor(viewport.width);
        target.height = Math.floor(viewport.height);
        task = page.render({ canvas: target, viewport });
        // Draw offscreen and copy over, so the old image stays up meanwhile.
        await task.promise;
        if (cancelled) return;
        // The canvas and text change from here; cache again only when both are done.
        drawnRef.current = null;
        canvas.width = target.width;
        canvas.height = target.height;
        canvas.getContext("2d")?.drawImage(target, 0, 0);
        setRendered(true);
        setFailed(false);
        const container = textRef.current;
        if (container) {
          try {
            const pdfjs = await loadPdfJs();
            if (cancelled) return;
            const textViewport = page.getViewport({ scale });
            container.replaceChildren();
            container.style.setProperty(
              "--total-scale-factor",
              String(scale * (textViewport.userUnit || 1)),
            );
            textLayer = new pdfjs.TextLayer({
              textContentSource: page.streamTextContent(),
              container,
              viewport: textViewport,
            });
            await textLayer.render();
            if (!cancelled) {
              // Cached only once the text is in too, so a draw cut short by
              // scrolling away or hiding the tab runs again on return.
              drawnRef.current = { doc, scale, pixelRatio };
              const end = document.createElement("div");
              end.className = "endOfContent";
              container.append(end);
            }
          } catch {
            if (!cancelled) {
              container.replaceChildren();
              drawnRef.current = { doc, scale, pixelRatio };
            }
          }
        } else {
          drawnRef.current = { doc, scale, pixelRatio };
        }
      } catch {
        if (!cancelled) {
          clearDrawing();
          setFailed(true);
        }
      }
    }, drawn ? 60 : 0);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
      task?.cancel();
      textLayer?.cancel();
    };
  }, [doc, number, scale, pixelRatio, near, visible, onMeasure]);

  return (
    <div
      ref={boxRef}
      data-pdf-page={number}
      data-pdf-rendered={rendered ? "true" : undefined}
      className="relative shrink-0 bg-white shadow-sm ring-1 ring-black/10"
      style={{ width, height }}
    >
      <canvas
        ref={canvasRef}
        aria-label={`Page ${number}`}
        className="block h-full w-full"
      />
      <div
        ref={textRef}
        className="textLayer"
        onPointerDown={(event) => {
          const layer = event.currentTarget;
          layer.classList.add("selecting");
          window.addEventListener(
            "pointerup",
            () => layer.classList.remove("selecting"),
            { once: true },
          );
        }}
      />
      {failed ? (
        <div className="absolute inset-0 grid place-items-center text-[12px] text-black/50">
          Couldn’t draw page {number}
        </div>
      ) : null}
    </div>
  );
}

/** The screen's pixel ratio, updated when the window moves to another display. */
function useDevicePixelRatio(): number {
  const [ratio, setRatio] = useState(() => window.devicePixelRatio || 1);
  useEffect(() => {
    if (typeof window.matchMedia !== "function") return;
    const query = window.matchMedia(`(resolution: ${ratio}dppx)`);
    const update = () => setRatio(window.devicePixelRatio || 1);
    query.addEventListener?.("change", update);
    return () => query.removeEventListener?.("change", update);
  }, [ratio]);
  return ratio;
}

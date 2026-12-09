import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { basename } from "../../../platform/tauri/fs";
import { AlertCircle, RotateCcw } from "../../../shared/ui/icons";
import { htmlPreviewUrl } from "../model/filePreview";

export const HTML_PREVIEW_DELAY = 200;
type PreviewPage = { id: string; urlPath: string; localAssets: boolean };

function closePreview(id: string): void {
  void invoke("file_preview_close", { id }).catch(() => undefined);
}

function closeExcept(retained: Set<string>, keep?: Set<string>): void {
  for (const id of retained) {
    if (!keep?.has(id)) {
      closePreview(id);
      retained.delete(id);
    }
  }
}

function errorMessage(reason: unknown): string {
  return reason instanceof Error ? reason.message : String(reason);
}

/** Sandboxed HTML preview served over the native custom protocol (opaque origin). */
export function HtmlPreview({
  source,
  path,
  cwd,
  active: paneActive,
}: {
  source: string;
  path: string;
  cwd: string;
  active: boolean;
}) {
  const [documentVisible, setDocumentVisible] = useState(
    () => !document.hidden,
  );
  const active = paneActive && documentVisible;
  const [frames, setFrames] = useState<PreviewPage[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refs = useRef({
    retained: new Set<string>(),
    shownId: null as string | null,
    currentId: null as string | null,
    openedWhileActive: false,
    lastReload: 0,
    lastTarget: `${path}\0${cwd}`,
  });

  useEffect(() => {
    const update = () => {
      setDocumentVisible(!document.hidden);
    };
    document.addEventListener("visibilitychange", update);
    return () => {
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  useEffect(() => {
    if (!active) {
      setFrames([]);
      setError(null);
    }
    return () => {
      const state = refs.current;
      closeExcept(state.retained);
      state.shownId = null;
      state.currentId = null;
      state.openedWhileActive = false;
    };
  }, [active]);

  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    const state = refs.current;
    const target = `${path}\0${cwd}`;
    const immediate =
      !state.openedWhileActive ||
      reload !== state.lastReload ||
      target !== state.lastTarget;
    state.openedWhileActive = true;
    state.lastReload = reload;
    state.lastTarget = target;

    const open = () => {
      setError(null);
      void invoke<PreviewPage>("file_preview_open", { source, path, cwd }).then(
        (created) => {
          if (cancelled) {
            closePreview(created.id);
            return;
          }
          state.retained.add(created.id);
          state.currentId = created.id;
          if (state.shownId === null || state.shownId === created.id) {
            state.shownId = created.id;
            closeExcept(state.retained, new Set([created.id]));
            setFrames([created]);
          } else {
            closeExcept(state.retained, new Set([state.shownId, created.id]));
            setFrames((list) =>
              list.length > 0 ? [list[0], created] : [created],
            );
          }
        },
        (reason: unknown) => {
          if (cancelled) {
            return;
          }
          // A failed update (say the draft grew past the size cap) keeps
          // the last good page up; the error shows only when nothing does.
          if (state.shownId !== null) {
            const shown = state.shownId;
            closeExcept(state.retained, new Set([shown]));
            state.currentId = shown;
            setFrames((list) => list.filter((frame) => frame.id === shown));
            return;
          }
          closeExcept(state.retained);
          state.currentId = null;
          setFrames([]);
          setError(errorMessage(reason));
        },
      );
    };

    if (immediate) {
      open();
      return () => {
        cancelled = true;
      };
    }
    const timer = window.setTimeout(open, HTML_PREVIEW_DELAY);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [source, path, cwd, active, reload]);

  const onFrameLoad = (loaded: PreviewPage) => {
    const state = refs.current;
    if (state.currentId !== loaded.id) {
      return;
    }
    state.shownId = loaded.id;
    setFrames((list) =>
      list.length === 1 && list[0].id === loaded.id ? list : [loaded],
    );
    closeExcept(state.retained, new Set([loaded.id]));
  };

  const shown = frames[0] ?? null;
  const fileName = basename(path);
  const statusLabel =
    shown && !shown.localAssets
      ? "Self-contained preview · local files unavailable"
      : "HTML preview · external requests blocked";

  return (
    <div className="flex h-full min-h-0 flex-col" data-html-file-preview="">
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-stroke pl-2.5 pr-36 text-[10px] text-content/45">
        <span
          className="min-w-0 truncate"
          title="Project-relative files load from this folder. External assets and network requests are blocked."
        >
          {statusLabel}
        </span>
        <button
          type="button"
          aria-label="Reload HTML preview"
          title="Reload preview"
          onClick={() => setReload((value) => value + 1)}
          className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content focus-visible:outline focus-visible:outline-accent"
        >
          <RotateCcw className="size-3" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {error ? (
        <div
          role="alert"
          className="grid min-h-0 flex-1 place-items-center p-6"
        >
          <div className="max-w-md text-center">
            <AlertCircle
              className="mx-auto mb-3 size-5 text-red-400"
              aria-hidden="true"
            />
            <p className="text-[13px] text-content">Couldn't render HTML</p>
            <p className="mt-1 text-[12px] leading-5 text-content/50">
              {error}
            </p>
            <button
              type="button"
              onClick={() => setReload((value) => value + 1)}
              className="mx-auto mt-4 flex h-7 items-center gap-1.5 rounded-md bg-content/10 px-2.5 text-[12px] text-content hover:bg-content/15 focus-visible:outline focus-visible:outline-accent"
            >
              <RotateCcw
                className="size-3"
                strokeWidth={1.75}
                aria-hidden="true"
              />
              Try again
            </button>
          </div>
        </div>
      ) : active && frames.length > 0 ? (
        <div className="relative min-h-0 flex-1 bg-white">
          {frames.map((frame, index) => {
            const pending = index > 0;
            return (
              <iframe
                key={frame.id}
                title={`HTML preview: ${fileName}`}
                src={htmlPreviewUrl(frame.urlPath)}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                data-html-preview-frame={pending ? undefined : ""}
                aria-hidden={pending || undefined}
                tabIndex={pending ? -1 : undefined}
                className={
                  pending
                    ? "pointer-events-none absolute inset-0 h-full w-full border-0 bg-white opacity-0"
                    : "block h-full w-full border-0 bg-white"
                }
                onLoad={() => onFrameLoad(frame)}
              />
            );
          })}
        </div>
      ) : (
        <div
          role="status"
          className="grid min-h-0 flex-1 place-items-center text-[12px] text-content/45"
        >
          {active ? "Rendering HTML…" : "Preview paused"}
        </div>
      )}
    </div>
  );
}

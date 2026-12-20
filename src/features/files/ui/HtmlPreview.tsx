import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { copyText } from "../../../platform/tauri/clipboard";
import { basename, statFiles } from "../../../platform/tauri/fs";
import { joinPath } from "../../../shared/lib/paths";
import { AlertCircle, RotateCcw } from "../../../shared/ui/icons";
import { htmlPreviewUrl } from "../model/filePreview";
import { watchFile } from "../model/fileWatch";
import {
  describeProblem,
  parsePreviewMessage,
  previewPagePath,
  problemsForAgent,
  withPreviewBridge,
  type PreviewProblem,
} from "../model/previewBridge";

export const HTML_PREVIEW_DELAY = 200;
type PreviewPage = { id: string; urlPath: string; localAssets: boolean };
type Frame = PreviewPage & {
  path: string;
  cwd: string;
  problems: PreviewProblem[];
  expanded: boolean;
};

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

// A stable dependency keeps unrelated reports and list toggles from restarting watches.
function watchKey(frame: Frame | null): string {
  if (!frame) {
    return "";
  }
  const paths = new Set<string>();
  for (const { missingPath } of frame.problems) {
    if (missingPath) {
      paths.add(joinPath(frame.cwd, missingPath));
    }
    if (paths.size === 8) {
      break;
    }
  }
  return [...paths].join("\0");
}

function ProblemList({ frame }: { frame: Frame }) {
  const [feedback, setFeedback] = useState("");
  useEffect(() => {
    if (!feedback) {
      return;
    }
    const timer = window.setTimeout(() => setFeedback(""), 1500);
    return () => window.clearTimeout(timer);
  }, [feedback]);

  return (
    <div className="max-h-48 shrink-0 overflow-y-auto bg-amber-500/5 px-3 py-2 text-[12px] text-content">
      <ul className="space-y-2 [overflow-wrap:anywhere]">
        {frame.problems.map(({ key, what, why }) => (
          <li key={key}>
            <strong className="font-medium">{what}</strong>
            <p className="text-content/70">{why}</p>
          </li>
        ))}
      </ul>
      <button
        type="button"
        onClick={() => {
          void copyText(problemsForAgent(frame.path, frame.problems)).then(
            () => setFeedback("Copied"),
            () => setFeedback("Copy failed"),
          );
        }}
        className="mt-2 rounded-md bg-content/10 px-2 py-1 hover:bg-content/15 focus-visible:outline focus-visible:outline-accent"
      >
        {feedback || "Copy for the agent"}
      </button>
    </div>
  );
}

/** Sandboxed HTML preview served over the native custom protocol (opaque origin). */
export function HtmlPreview({
  source,
  path,
  cwd,
  active: paneActive,
  onReload,
  onOpenFile,
}: {
  source: string;
  path: string;
  cwd: string;
  active: boolean;
  onReload?: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const [documentVisible, setDocumentVisible] = useState(
    () => !document.hidden,
  );
  const active = paneActive && documentVisible;
  const [frames, setFrames] = useState<Frame[]>([]);
  const shown = frames[0] ?? null;
  const elements = useRef(new Map<string, HTMLIFrameElement>());
  const reloadedAt = useRef(new Map<string, number>());
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const refs = useRef({
    retained: new Set<string>(),
    shownId: null as string | null,
    currentId: null as string | null,
    openedWhileActive: false,
    lastReload: 0,
    lastTarget: `${path}\0${cwd}`,
    lastLink: 0,
  });

  useLayoutEffect(() => {
    if (!active) {
      return;
    }
    const receive = (event: MessageEvent) => {
      const frame = frames.find(
        ({ id }) =>
          event.source &&
          event.source === elements.current.get(id)?.contentWindow,
      );
      if (!frame) {
        return;
      }
      const message = parsePreviewMessage(event.data);
      if (!message) {
        return;
      }
      if (message.type === "monocode:preview-problem") {
        const problem = describeProblem(message, frame);
        // Before any state change: the page can skip the bridge's own limit.
        if (
          frame.problems.length >= 50 ||
          frame.problems.some(({ key }) => key === problem.key)
        ) {
          return;
        }
        setFrames((list) =>
          list.map((item) => {
            if (
              item.id !== frame.id ||
              item.problems.length >= 50 ||
              item.problems.some(({ key }) => key === problem.key)
            ) {
              return item;
            }
            return {
              ...item,
              problems: [...item.problems, problem],
              expanded: item.expanded || message.kind === "blank",
            };
          }),
        );
        return;
      }
      if (
        frame !== shown ||
        document.activeElement !== elements.current.get(frame.id)
      ) {
        return;
      }
      // The page can post these itself, so it takes a real click in the frame
      // (WebKit marks the app's window active for it) and at most one a second.
      const now = Date.now();
      if (
        !navigator.userActivation?.isActive ||
        now - refs.current.lastLink < 1000
      ) {
        return;
      }
      refs.current.lastLink = now;
      if (message.type === "monocode:open-link") {
        void openUrl(message.url).catch(() => undefined);
      } else {
        const relative = previewPagePath(message.url, frame);
        if (relative) {
          onOpenFile?.(joinPath(frame.cwd, relative));
        }
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [active, frames, shown, onOpenFile]);

  const missing = watchKey(active ? shown : null);
  useEffect(() => {
    reloadedAt.current.clear();
  }, [path, cwd]);

  useEffect(() => {
    if (!missing) {
      return;
    }
    const paths = missing.split("\0");
    let timer = 0;
    let generation = 0;
    const check = () => {
      const sample = ++generation;
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // A watch also fires on its first sample, even for a missing or refused file.
        void statFiles(paths)
          .then((stats) => {
            if (sample !== generation) {
              return;
            }
            let changed = false;
            for (const { path, mtimeMs } of stats) {
              if (
                mtimeMs !== null &&
                (reloadedAt.current.has(path) ||
                  reloadedAt.current.size < 50) &&
                reloadedAt.current.get(path) !== mtimeMs
              ) {
                reloadedAt.current.set(path, mtimeMs);
                changed = true;
              }
            }
            if (changed) {
              setReload((value) => value + 1);
            }
          })
          .catch(() => undefined);
      }, 150);
    };
    const stops = paths.map((path) => watchFile(path, check));
    // A file already watched by another tab may have its first sample.
    check();
    return () => {
      generation++;
      window.clearTimeout(timer);
      stops.forEach((stop) => stop());
    };
  }, [missing]);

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
      void invoke<PreviewPage>("file_preview_open", {
        source: withPreviewBridge(source),
        path,
        cwd,
      }).then(
        (page) => {
          const created: Frame = {
            ...page,
            path,
            cwd,
            problems: [],
            expanded: false,
          };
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
      list
        .filter((frame) => frame.id === loaded.id)
        .map((frame) => ({
          ...frame,
          // A reader going through the list keeps it open across a reload.
          expanded:
            frame.expanded ||
            (list[0].expanded &&
              list[0].path === frame.path &&
              list[0].cwd === frame.cwd),
        })),
    );
    closeExcept(state.retained, new Set([loaded.id]));
  };

  const reloadPreview = () => {
    setReload((value) => value + 1);
    onReload?.();
  };
  const fileName = basename(path);
  const statusLabel =
    shown && !shown.localAssets
      ? "Self-contained preview · local files unavailable"
      : "HTML preview · external requests blocked";

  return (
    <div className="flex h-full min-h-0 flex-col" data-html-file-preview="">
      <div className="flex h-7 shrink-0 items-center gap-1.5 border-b border-stroke pl-2.5 pr-36 text-[10px] text-content/45">
        {shown?.problems.length ? (
          <button
            type="button"
            aria-expanded={shown.expanded}
            onClick={() =>
              setFrames((list) =>
                list.map((frame) =>
                  frame.id === shown.id
                    ? { ...frame, expanded: !frame.expanded }
                    : frame,
                ),
              )
            }
            className="min-w-0 truncate rounded text-amber-700 hover:underline focus-visible:outline focus-visible:outline-accent dark:text-amber-400"
          >
            {shown.problems.length}{" "}
            {shown.problems.length === 1 ? "problem" : "problems"} on this page
          </button>
        ) : (
          <span
            className="min-w-0 truncate"
            title="Project-relative files load from this folder. External assets and network requests are blocked."
          >
            {statusLabel}
          </span>
        )}
        <button
          type="button"
          aria-label="Reload HTML preview"
          title="Reload preview"
          onClick={reloadPreview}
          className="grid size-5 shrink-0 place-items-center rounded text-content/45 hover:bg-content/10 hover:text-content focus-visible:outline focus-visible:outline-accent"
        >
          <RotateCcw className="size-3" strokeWidth={1.75} aria-hidden="true" />
        </button>
      </div>
      {shown?.expanded && shown.problems.length > 0 && (
        <ProblemList key={shown.id} frame={shown} />
      )}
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
              onClick={reloadPreview}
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
                ref={(element) => {
                  if (element) {
                    elements.current.set(frame.id, element);
                  } else {
                    elements.current.delete(frame.id);
                  }
                }}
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

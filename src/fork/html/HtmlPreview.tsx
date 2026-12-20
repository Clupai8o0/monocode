import { invoke } from "@tauri-apps/api/core";
import { openUrl } from "@tauri-apps/plugin-opener";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { watchFile } from "../../features/files/model/fileWatch";
import { copyText } from "../../platform/tauri/clipboard";
import { statFiles } from "../../platform/tauri/fs";
import { RotateCcw } from "../../shared/ui/icons";
import { displayPath, joinPath } from "../../shared/lib/paths";
import { AskChatMenu } from "../askChat/AskChatRegion";
import {
  useFrameSelection,
  withSelectionBridge,
} from "../askChat/htmlSelectionBridge";
import { ASK_CHAT_ENABLED } from "../askChat/useAskChatSelection";
import { htmlPreviewUrl } from "./htmlModel";
import {
  describeProblem,
  parsePreviewMessage,
  previewPagePath,
  problemsForAgent,
  withPreviewBridge,
  type PreviewProblem,
} from "./previewBridge";

export const HTML_PREVIEW_DELAY = 200;
type PreviewPage = { id: string; urlPath: string; localAssets: boolean };
type Frame = PreviewPage & {
  source: string;
  path: string;
  cwd: string;
  problems: PreviewProblem[];
};
const EMPTY_PREVIEW: { snapshot: Frame | null; expanded: boolean } = {
  snapshot: null,
  expanded: false,
};

// Must match the aggregate-budget error in src-tauri/src/fork_html.rs. A single
// source over the whole budget has its own message, and freeing can't help it.
const PREVIEW_MEMORY_FULL = "HTML preview memory is full.";

function removePreview(id: string): Promise<unknown> {
  return invoke("fork_html_preview_remove", { id }).catch(() => undefined);
}

function errorMessage(reason: unknown) {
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

/** Only native-served, opaque-origin pages run scripts. Never use app srcdoc. */
export function HtmlPreview({
  source,
  title,
  path,
  cwd,
  active: paneActive = true,
  onReload,
  onOpenFile,
}: {
  source: string;
  title: string;
  path: string;
  cwd: string;
  active?: boolean;
  onReload?: () => void;
  onOpenFile?: (path: string) => void;
}) {
  const [documentVisible, setDocumentVisible] = useState(
    () => !document.hidden,
  );
  const active = paneActive && documentVisible;
  const [{ snapshot, expanded }, setPreview] = useState(EMPTY_PREVIEW);
  const page =
    active && snapshot?.path === path && snapshot.cwd === cwd ? snapshot : null;
  const reloadedAt = useRef(new Map<string, number>());
  const lastLink = useRef(0);
  const retained = useRef(new Set<string>());
  const currentId = useRef<string | null>(null);
  // Native calls still holding, or about to release, budget for this preview.
  const unsettled = useRef(new Set<Promise<unknown>>());
  const [error, setError] = useState<string | null>(null);
  const [reload, setReload] = useState(0);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { selection, dismissSelection } = useFrameSelection(
    frameRef,
    displayPath(path, cwd),
    page?.id ?? null,
  );

  // Listen in the commit that inserts the frame, before its first script runs.
  useLayoutEffect(() => {
    if (!page) {
      return;
    }
    const receive = (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || !event.source || event.source !== frame.contentWindow) {
        return;
      }
      const message = parsePreviewMessage(event.data);
      if (!message) {
        return;
      }
      if (message.type === "monocode:preview-problem") {
        const problem = describeProblem(message, page);
        // The page can bypass the bridge's own limit or send a batch at once.
        const canAdd = (current: Frame) =>
          current.problems.length < 50 &&
          !current.problems.some(({ key }) => key === problem.key);
        if (!canAdd(page)) {
          return;
        }
        setPreview((current) => {
          const prior = current.snapshot;
          if (prior?.id !== page.id || !canAdd(prior)) {
            return current;
          }
          return {
            snapshot: { ...prior, problems: [...prior.problems, problem] },
            expanded: current.expanded || message.kind === "blank",
          };
        });
        return;
      }
      // A message alone is not proof of a click inside this frame.
      const now = Date.now();
      if (
        document.activeElement !== frame ||
        !navigator.userActivation?.isActive ||
        now - lastLink.current < 1000
      ) {
        return;
      }
      lastLink.current = now;
      if (message.type === "monocode:open-link") {
        void openUrl(message.url).catch(() => undefined);
      } else {
        const relative = previewPagePath(message.url, page);
        if (relative) {
          onOpenFile?.(joinPath(page.cwd, relative));
        }
      }
    };
    window.addEventListener("message", receive);
    return () => window.removeEventListener("message", receive);
  }, [page, onOpenFile]);

  const missing = watchKey(page);
  useEffect(() => {
    setPreview(EMPTY_PREVIEW);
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
    const update = () => setDocumentVisible(!document.hidden);
    document.addEventListener("visibilitychange", update);
    return () => document.removeEventListener("visibilitychange", update);
  }, []);
  useEffect(() => {
    if (!active) {
      setPreview(EMPTY_PREVIEW);
    }
    return () => {
      for (const id of retained.current) {
        removePreview(id);
      }
      retained.current.clear();
      currentId.current = null;
    };
  }, [active]);
  useEffect(() => {
    if (!active) {
      return;
    }
    let cancelled = false;
    const track = <T,>(call: Promise<T>) => {
      unsettled.current.add(call);
      const settle = () => unsettled.current.delete(call);
      call.then(settle, settle);
      return call;
    };
    const release = (id: string) => track(removePreview(id));
    const create = () =>
      track(
        invoke<PreviewPage>("fork_html_preview_create", {
          source: withPreviewBridge(
            ASK_CHAT_ENABLED ? withSelectionBridge(source) : source,
          ),
          path,
          cwd,
        }).then((created) => {
          if (cancelled) {
            void release(created.id);
            return null;
          }
          return created;
        }),
      );
    // The old page's draft and the new one can't both fit once a source passes
    // half the budget, so a full budget gives up the old page and tries once
    // more. Only this run's predecessors can be held here: a newer run cancels
    // this one before it can free anything.
    const createWithinBudget = async () => {
      try {
        return await create();
      } catch (reason) {
        const canFree = retained.current.size > 0 || unsettled.current.size > 0;
        if (
          cancelled ||
          !canFree ||
          !errorMessage(reason).startsWith(PREVIEW_MEMORY_FULL)
        ) {
          throw reason;
        }
        for (const id of retained.current) {
          void release(id);
        }
        retained.current.clear();
        currentId.current = null;
        setPreview((current) => ({ ...current, snapshot: null }));
        while (!cancelled && unsettled.current.size > 0) {
          await Promise.allSettled([...unsettled.current]);
        }
        return cancelled ? null : await create();
      }
    };
    const timer = setTimeout(() => {
      setError(null);
      void createWithinBudget().then(
        (created) => {
          if (!created) {
            return;
          }
          if (cancelled) {
            removePreview(created.id);
            return;
          }
          retained.current.add(created.id);
          currentId.current = created.id;
          setPreview((current) => ({
            snapshot: { ...created, source, path, cwd, problems: [] },
            expanded: current.expanded,
          }));
        },
        (reason: unknown) => {
          if (!cancelled) {
            for (const id of retained.current) {
              removePreview(id);
            }
            retained.current.clear();
            currentId.current = null;
            setPreview(EMPTY_PREVIEW);
            setError(errorMessage(reason));
          }
        },
      );
    }, HTML_PREVIEW_DELAY);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [source, path, cwd, active, reload]);

  const reloadPreview = () => {
    setReload((value) => value + 1);
    onReload?.();
  };

  return (
    <div className="flex h-full min-h-0 flex-col" data-html-file-preview="">
      <div className="flex h-7 shrink-0 items-center gap-2 border-b border-stroke px-2.5 text-[10px] text-content/45">
        {page?.problems.length ? (
          <button
            type="button"
            aria-expanded={expanded}
            onClick={() =>
              setPreview((current) => ({
                ...current,
                expanded: !current.expanded,
              }))
            }
            className="min-w-0 flex-1 truncate rounded text-left text-amber-700 hover:underline focus-visible:outline focus-visible:outline-accent dark:text-amber-400"
          >
            {page.problems.length}{" "}
            {page.problems.length === 1 ? "problem" : "problems"} on this page
          </button>
        ) : (
          <span
            className="min-w-0 flex-1 truncate"
            title="Project-relative images, styles, scripts and media are supported. External assets and network requests are blocked."
          >
            {page && !page.localAssets
              ? "Self-contained preview · local assets unavailable"
              : "HTML preview · external requests blocked"}
          </span>
        )}
        <button
          type="button"
          aria-label="Reload HTML preview"
          title="Reload preview"
          onClick={reloadPreview}
          className="grid size-5 shrink-0 place-items-center rounded hover:bg-content/10 hover:text-content focus-visible:outline focus-visible:outline-accent"
        >
          <RotateCcw className="size-3" />
        </button>
      </div>
      {expanded && page && page.problems.length > 0 && (
        <ProblemList key={`problems-${page.id}`} frame={page} />
      )}
      {error ? (
        <div
          role="alert"
          className="grid flex-1 place-content-center gap-2 p-5 text-center text-[12px] text-content/65"
        >
          <p>Couldn’t render HTML</p>
          <p>{error}</p>
          <button type="button" onClick={reloadPreview} className="text-accent">
            Try again
          </button>
        </div>
      ) : page ? (
        <iframe
          key={page.id}
          ref={frameRef}
          title={`HTML preview: ${title}`}
          src={htmlPreviewUrl(page.urlPath)}
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          className="min-h-0 w-full flex-1 border-0 bg-white"
          aria-busy={page.source !== source}
          onLoad={() => {
            if (currentId.current !== page.id) {
              return;
            }
            // A previous page may still request media while its replacement
            // is loading. Release old tokens only once the new frame is ready.
            for (const id of retained.current) {
              if (id !== page.id) {
                removePreview(id);
                retained.current.delete(id);
              }
            }
          }}
        />
      ) : (
        <div
          role="status"
          className="grid flex-1 place-items-center text-[12px] text-content/45"
        >
          {active ? "Rendering HTML…" : "Preview paused"}
        </div>
      )}
      <AskChatMenu
        selection={selection}
        onDismiss={dismissSelection}
        overWhitePage
      />
    </div>
  );
}

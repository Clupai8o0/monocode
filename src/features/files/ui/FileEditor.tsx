import { acceptCompletion, completionStatus } from "@codemirror/autocomplete";
import { indentLess, indentMore } from "@codemirror/commands";
import {
  foldGutter,
  foldKeymap,
  getIndentUnit,
  indentUnit,
} from "@codemirror/language";
import {
  Annotation,
  Compartment,
  countColumn,
  EditorSelection,
  Prec,
  StateField,
  Transaction,
  type EditorState,
  type Text,
} from "@codemirror/state";
import {
  Decoration,
  type DecorationSet,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  keymap,
  lineNumbers,
} from "@codemirror/view";
import {
  AlertCircle,
  ChevronDown,
  ChevronUp,
  FolderOpen,
  RotateCcw,
} from "../../../shared/ui/icons";
import { formatInteger } from "../../../shared/lib/numbers";
import { minimalSetup } from "codemirror";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  MarkdownViewShell,
  useMarkdownMode,
} from "../../sessions/ui/MarkdownModeToggle";
import { loadFileViewMode, saveFileViewMode } from "../model/fileViewMode";
import { isHtmlPath } from "../model/filePreview";
import {
  isOpenInAppBinaryPath,
  isOpenInAppReadError,
} from "../model/openInApp";
import { HtmlPreview } from "./HtmlPreview";
import { OpenInAppBar, OpenInAppCard } from "./OpenInApp";
import { useColorScheme } from "../../../shared/hooks/useColorScheme";
import { useLockOverscroll } from "../../../shared/hooks/useLockOverscroll";
import { isLightScheme } from "../../settings/model/appearance";
import { loadAutosave, loadFormatOnSave } from "../../settings/model/settings";
import { formatText } from "../../../shared/lib/format";
import { report } from "../../../platform/errors/report";
import { IS_MAC, IS_WIN } from "../../../platform/tauri/platform";
import {
  basename,
  gitDiffFiles,
  gitFileDiff,
  gitStageContents,
  DiskConflictError,
  isMissingFileError,
  notifyGitChanged,
  readTextFileVersioned,
  REMOTE_PATH_PREFIX,
  revealPath,
  subscribeGitChanged,
  writeTextFileChecked,
  type GitFileDiffKind,
} from "../../../platform/tauri/fs";
import { syncWatchedMtime, watchFile } from "../model/fileWatch";
import {
  canAutosave as syncCanAutosave,
  type Conflict,
  type DiskRead,
  initialSync,
  keepMineExpected,
  onDiskRead,
  onSaved,
  onSaveRefused,
  type SyncState,
} from "../model/fileSync";
import { DiskChangeBar } from "./DiskChangeBar";
import { displayPath } from "../../../shared/lib/paths";
import type { EditorNavigation } from "../../search/model/search";
import { MarkdownDocumentPreview } from "../../sessions/ui/MarkdownDocumentPreview";
import {
  DiffCommentComposer,
  type DiffCommentComposerTarget,
} from "../../source-control/ui/DiffCommentComposer";
import { editorAutocomplete } from "../editor/editorAutocomplete";
import { languageForPath, schemeExtensions } from "../editor/editorChrome";
import {
  detectLineEnding,
  type LineEnding,
  normalizeLineBreaks,
  preserveEditorViewport,
  replaceEditorDoc,
  restoreLineEnding,
} from "../editor/editorDoc";
import {
  editorMatching,
  editorTyping,
  tryExpandEmmet,
} from "../editor/editorEditing";
import {
  EditorSelectionMenu,
  type EditorSelectionTarget,
} from "./EditorSelectionMenu";
import {
  diffActiveChunkIndex,
  diffLineStatsForView,
  diffNavigablePositions,
  diffNavUpdateRelevant,
  diffScrollToChunk,
  editorGit,
  setGitOriginal,
} from "../editor/editorGit";
import { editorLint } from "../editor/editorLint";
import { editorSearch } from "../editor/editorSearch";
import { editorScrollbar } from "../editor/editorScrollbar";
import { FilePreviewSearch } from "./FilePreviewSearch";

type EditorNavigationRequest = EditorNavigation & { token: number };

export const FILE_EDITOR_AUTOSAVE_DELAY_MS = 1_000;

const REVEAL_LABEL = IS_MAC
  ? "Show in Finder"
  : IS_WIN
    ? "Show in File Explorer"
    : "Open Containing Folder";

const editorScheme = new Compartment();
const editorGitConfig = new Compartment();

type Props = {
  path: string;
  cwd: string;
  active: boolean;
  /** On screen (its tab is the pane's current one), focused or not. */
  visible?: boolean;
  showDiff?: boolean;
  navigation?: EditorNavigationRequest | null;
  onDirtyChange: (path: string, dirty: boolean) => void;
  onErrorCountChange?: (path: string, count: number) => void;
  onOpenFile?: (path: string) => void;
};

type LoadState =
  | { status: "loading" }
  | { status: "ready"; content: string }
  | { status: "error"; message: string };

type SaveState =
  | { status: "idle" | "saving" | "saved" }
  | { status: "error"; message: string };

/** What the file view needs from the live CodeMirror document. */
export type EditorHandle = {
  text(): string;
  dirty(): boolean;
  /** Replace the buffer with the disk copy and mark it saved (drops edits). */
  replaceFromDisk(content: string): void;
  /** The buffer already matches the disk: mark it saved. */
  markSaved(): void;
  /** Run the normal save (format on save, then onSave). */
  save(): void;
};

/** Read the disk copy for the sync model; a missing file is not an error. */
async function readDisk(
  path: string,
): Promise<{ read: DiskRead; raw: string | null }> {
  try {
    const { content, version } = await readTextFileVersioned(path);
    return {
      read: { kind: "present", content: normalizeLineBreaks(content), version },
      raw: content,
    };
  } catch (error) {
    if (isMissingFileError(error)) {
      return { read: { kind: "missing" }, raw: null };
    }
    throw error;
  }
}

export function FileEditor(props: Props) {
  // The changes view also mounts FileEditor directly, bypassing FilePane.
  if (isOpenInAppBinaryPath(props.path)) {
    return <OpenInAppCard path={props.path} />;
  }
  return <EditorWithOpenInApp {...props} />;
}

function EditorWithOpenInApp(props: Props) {
  // Keyed by path: a reused editor showing another file starts clean.
  const [dirtyPath, setDirtyPath] = useState<string | null>(null);
  const dirty = dirtyPath === props.path;
  const { onDirtyChange } = props;
  const dirtyChange = useCallback(
    (path: string, next: boolean) => {
      setDirtyPath((shown) => (next ? path : shown === path ? null : shown));
      onDirtyChange(path, next);
    },
    [onDirtyChange],
  );
  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col">
      <OpenInAppBar path={props.path} dirty={dirty} />
      <TextFileEditor {...props} onDirtyChange={dirtyChange} />
    </div>
  );
}

function TextFileEditor({
  path,
  cwd,
  active,
  visible = active,
  showDiff = false,
  navigation,
  onDirtyChange,
  onErrorCountChange,
  onOpenFile,
}: Props) {
  const [loadState, setLoadState] = useState<LoadState>({ status: "loading" });
  const [saveState, setSaveState] = useState<SaveState>({ status: "idle" });
  const [reloadKey, setReloadKey] = useState(0);
  const [draft, setDraft] = useState("");
  const reloadGitDiff = useRef<(() => void) | null>(null);
  const [gitBase, setGitBase] = useState<{
    path: string;
    original: string;
    kind: GitFileDiffKind;
    lineEnding: LineEnding;
    eolOnly: boolean;
  } | null>(null);
  const markdown = isMarkdownPath(path);
  const svg = isSvgPath(path);
  const html = isHtmlPath(path);
  // Diff tabs open as source: the git gutter only renders in the editor.
  const [mode, setMode] = useMarkdownMode(
    showDiff ? `review:${path}` : path,
    showDiff ? "source" : loadFileViewMode(),
  );
  const sourceNavigationToken = useRef<number | undefined>(undefined);
  useEffect(() => {
    if (
      !navigation ||
      (!markdown && !svg && !html) ||
      sourceNavigationToken.current === navigation.token
    )
      return;
    sourceNavigationToken.current = navigation.token;
    setMode("source");
  }, [markdown, svg, html, navigation, setMode]);
  const saveQueue = useRef<Promise<void>>(Promise.resolve());
  const saveGeneration = useRef(0);
  const loadGeneration = useRef(0);
  // Bumped each time a file is opened; a save that outlives an open must not
  // vouch for the text that open put on screen.
  const openGeneration = useRef(0);
  const dirtyRef = useRef(false);
  // Which disk version the buffer came from, and any conflict on screen.
  const syncRef = useRef<SyncState>({ baseVersion: null, conflict: null });
  const [conflict, setConflict] = useState<Conflict | null>(null);
  const [resolving, setResolving] = useState(false);
  const editorRef = useRef<EditorHandle | null>(null);
  // The same view can switch files while a save is queued: remember each
  // file's last saved version (numbered, so a save can tell whether it came
  // from a save queued ahead of it) so that save checks against its own file.
  const pathRef = useRef(path);
  pathRef.current = path;
  const savedVersions = useRef(
    new Map<string, { version: string; seq: number }>(),
  );
  const saveSeq = useRef(0);
  const eolRef = useRef<LineEnding>("\n");
  const onDirtyChangeRef = useRef(onDirtyChange);
  onDirtyChangeRef.current = onDirtyChange;

  const applyDiskContent = useCallback((raw: string) => {
    // CodeMirror documents are LF-only; keep the editor in that convention
    // and restore the file's own line endings on save. Feeding CRLF text
    // into the LF document doubles every line (see editorDoc.ts).
    eolRef.current = detectLineEnding(raw);
    const content = normalizeLineBreaks(raw);
    setLoadState((current) => {
      if (current.status === "ready" && current.content === content) {
        return current;
      }
      return { status: "ready", content };
    });
    setDraft(content);
  }, []);

  const setSync = useCallback((next: SyncState) => {
    syncRef.current = next;
    setConflict(next.conflict);
  }, []);

  /**
   * Re-read the file after a watcher event and let the sync model decide:
   * nothing (our own save), a quiet reload (no unsaved edits), or the
   * "changed on disk" bar (unsaved edits). Never overwrites unsaved edits.
   */
  const reloadFromDisk = useCallback(async () => {
    const generation = ++loadGeneration.current;
    let disk: Awaited<ReturnType<typeof readDisk>>;
    try {
      disk = await readDisk(path);
    } catch (error: unknown) {
      if (generation !== loadGeneration.current) return;
      // Unreadable now (binary, too large...): keep unsaved edits on screen.
      if (dirtyRef.current) return;
      setLoadState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
      return;
    }
    if (generation !== loadGeneration.current) return;
    const editor = editorRef.current;
    if (!editor && disk.raw !== null && disk.read.kind === "present") {
      // Still opening (this read replaced the opening one): no edits on
      // screen to protect, so just finish opening with the disk copy.
      setSync(initialSync(disk.read.version));
      applyDiskContent(disk.raw);
      return;
    }
    const dirty = editor ? editor.dirty() : dirtyRef.current;
    const text = editor ? editor.text() : "";
    const { state, action } = onDiskRead(syncRef.current, disk.read, {
      dirty,
      text,
    });
    setSync(state);
    if (disk.raw === null) return;
    if (action.type === "reload") {
      applyDiskContent(disk.raw);
      editorRef.current?.replaceFromDisk(normalizeLineBreaks(disk.raw));
    } else if (action.type === "markSaved") {
      eolRef.current = detectLineEnding(disk.raw);
      editorRef.current?.markSaved();
    }
  }, [applyDiskContent, path, setSync]);

  /** Bar: drop my edits and show the disk copy. */
  const reloadDiskCopy = useCallback(async () => {
    const generation = ++loadGeneration.current;
    setResolving(true);
    try {
      const disk = await readDisk(path);
      // Another file is on screen now, or a newer read won: drop this one.
      if (generation !== loadGeneration.current || pathRef.current !== path) {
        return;
      }
      if (disk.read.kind === "missing" || disk.raw === null) {
        setSync({ ...syncRef.current, conflict: { kind: "deleted" } });
        return;
      }
      setSync({ baseVersion: disk.read.version, conflict: null });
      applyDiskContent(disk.raw);
      editorRef.current?.replaceFromDisk(disk.read.content);
    } catch (error) {
      if (generation !== loadGeneration.current) return;
      setSaveState({
        status: "error",
        message: error instanceof Error ? error.message : String(error),
      });
    } finally {
      setResolving(false);
    }
  }, [applyDiskContent, path, setSync]);

  /** Bar: save my text over the disk copy (or write a deleted file again). */
  const keepMine = useCallback(() => {
    const expected = keepMineExpected(syncRef.current);
    setSync({ baseVersion: expected, conflict: null });
    editorRef.current?.save();
  }, [setSync]);

  useEffect(() => {
    dirtyRef.current = false;
    syncRef.current = { baseVersion: null, conflict: null };
    setConflict(null);
    let cancelled = false;
    setLoadState({ status: "loading" });
    setSaveState({ status: "idle" });
    openGeneration.current += 1;
    const generation = ++loadGeneration.current;
    void readTextFileVersioned(path)
      .then(({ content, version }) => {
        if (cancelled || generation !== loadGeneration.current) return;
        syncRef.current = initialSync(version);
        applyDiskContent(content);
      })
      .catch((error: unknown) => {
        if (cancelled || generation !== loadGeneration.current) return;
        setLoadState({
          status: "error",
          message: error instanceof Error ? error.message : String(error),
        });
      });
    return () => {
      cancelled = true;
    };
  }, [applyDiskContent, path, reloadKey]);

  useEffect(() => {
    if (!showDiff) {
      setGitBase(null);
      return;
    }
    const relative = displayPath(path, cwd);
    if (!cwd || cwd === "~" || !relative || relative === path) {
      setGitBase(null);
      return;
    }
    let cancelled = false;
    let generation = 0;
    setGitBase(null);

    const load = () => {
      const request = ++generation;
      void (async () => {
        const { files } = await gitDiffFiles(cwd);
        const file = files.find((entry) => entry.relative === relative);
        // Normalized equality alone cannot distinguish autocrlf from a real change.
        const kind = file?.staged && !file.unstaged ? "staged" : "unstaged";
        const diff = await gitFileDiff(cwd, relative, kind);
        if (cancelled || request !== generation) return;
        if (diff.binary || diff.tooLarge) {
          setGitBase(null);
          return;
        }
        const original = normalizeLineBreaks(diff.original);
        setGitBase({
          path,
          original,
          kind,
          lineEnding: detectLineEnding(diff.original || diff.current),
          eolOnly:
            !!(file?.staged || file?.unstaged) &&
            diff.original !== diff.current &&
            original === normalizeLineBreaks(diff.current),
        });
      })().catch(() => {
        if (!cancelled && request === generation) setGitBase(null);
      });
    };

    load();
    const onFocus = () => {
      if (!document.hidden) load();
    };
    const onGit = () => {
      if (!document.hidden) load();
    };
    reloadGitDiff.current = load;
    window.addEventListener("focus", onFocus);
    document.addEventListener("visibilitychange", onFocus);
    const unsubGit = subscribeGitChanged(onGit, cwd);
    return () => {
      cancelled = true;
      reloadGitDiff.current = null;
      window.removeEventListener("focus", onFocus);
      document.removeEventListener("visibilitychange", onFocus);
      unsubGit();
    };
  }, [cwd, path, showDiff]);

  const gitDiff = gitBase?.path === path ? gitBase : null;
  const gitOriginal = gitDiff?.original ?? null;
  const tooLarge =
    loadState.status === "error" &&
    loadState.message.startsWith("File is too large to edit");
  const watchDisk = loadState.status !== "loading" && !tooLarge;

  useEffect(() => {
    // A failed read can be a rebuild in progress. Keep the same subscription.
    if (!watchDisk) {
      return;
    }
    let timer = 0;
    const stop = watchFile(path, () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        // A tool with no reported paths nudges every editor. Only refresh
        // this diff if its actual disk version changed.
        const before = keepMineExpected(syncRef.current);
        void reloadFromDisk().then(() => {
          if (pathRef.current === path && before !== keepMineExpected(syncRef.current)) {
            reloadGitDiff.current?.();
          }
        });
      }, 50);
    });
    return () => {
      window.clearTimeout(timer);
      stop();
    };
  }, [watchDisk, path, reloadFromDisk]);

  const save = useCallback(
    async (content: string) => {
      const generation = ++saveGeneration.current;
      setSaveState({ status: "saving" });
      const serializedContent = restoreLineEnding(content, eolRef.current);
      const queuedBase = syncRef.current.baseVersion;
      const openedAt = openGeneration.current;
      const savedBefore = savedVersions.current.get(path)?.seq ?? 0;
      // The expected version is read when this save's turn comes, so a save
      // queued behind another one checks against that one's result. While
      // the file is not on screen, or still loading after a switch back, the
      // last save of this file (or the version the edit started from) stands in.
      const operation = saveQueue.current.then(() => {
        // Check against the version this text started from, or what a save
        // queued ahead of it wrote. Never the live base: a reload or reopen
        // since may have moved it to a version that never saw this text.
        const saved = savedVersions.current.get(path);
        const ahead = saved && saved.seq > savedBefore ? saved.version : null;
        return writeTextFileChecked(
          path,
          serializedContent,
          ahead ?? queuedBase,
        );
      });
      saveQueue.current = operation.then(
        () => {},
        () => {},
      );
      try {
        const { version } = await operation;
        savedVersions.current.set(path, {
          version,
          seq: ++saveSeq.current,
        });
        if (pathRef.current === path) {
          if (openGeneration.current === openedAt) {
            setSync(onSaved(syncRef.current, version));
          } else {
            // The file was reopened while this save waited: the text on
            // screen may predate it. Let the sync model compare with disk.
            void reloadFromDisk();
          }
        }
        await syncWatchedMtime(path);
        notifyGitChanged();
        if (generation === saveGeneration.current) {
          setSaveState({ status: "saved" });
        }
      } catch (error) {
        if (error instanceof DiskConflictError) {
          // Refused: the disk changed or the file is gone. Nothing was
          // written; show the bar with what is on disk now.
          if (pathRef.current !== path) throw error;
          try {
            const disk = await readDisk(path);
            setSync(onSaveRefused(syncRef.current, disk.read));
          } catch {
            setSync(
              onSaveRefused(syncRef.current, { kind: "missing" }),
            );
          }
          if (generation === saveGeneration.current) {
            setSaveState({ status: "idle" });
          }
          throw error;
        }
        const message = error instanceof Error ? error.message : String(error);
        if (generation === saveGeneration.current) {
          setSaveState({ status: "error", message });
        }
        throw error;
      }
    },
    [path, reloadFromDisk, setSync],
  );

  const stageGit = useCallback(
    async (contents: string) => {
      const relative = displayPath(path, cwd);
      if (!cwd || cwd === "~" || !relative || relative === path) {
        throw new Error("Can't stage this file");
      }
      if (!gitDiff || gitDiff.kind !== "unstaged") {
        throw new Error("Only unstaged changes can be staged");
      }
      try {
        // Keep the index convention outside the selected text hunk.
        await gitStageContents(
          cwd,
          relative,
          restoreLineEnding(contents, gitDiff.lineEnding),
        );
        notifyGitChanged();
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        setSaveState({ status: "error", message });
        throw error;
      }
    },
    [cwd, path, gitDiff],
  );

  const dirtyChange = useCallback(
    (dirty: boolean) => {
      dirtyRef.current = dirty;
      onDirtyChange(path, dirty);
      if (dirty) {
        setSaveState((current) =>
          current.status === "saving" ? current : { status: "idle" },
        );
        return;
      }
      // Back to clean (saved or undone) while the bar shows: let the sync
      // model look again; with no edits left it reloads the disk copy.
      if (syncRef.current.conflict) void reloadFromDisk();
    },
    [onDirtyChange, path, reloadFromDisk],
  );

  const errorCountChange = useCallback(
    (count: number) => onErrorCountChange?.(path, count),
    [onErrorCountChange, path],
  );

  const relativePath = path.startsWith(`${cwd}/`)
    ? path.slice(cwd.length + 1)
    : path;

  if (loadState.status === "loading") {
    return (
      <div className="grid h-full place-items-center text-[12px] text-content/45">
        Opening {basename(path)}…
      </div>
    );
  }

  if (
    loadState.status === "error" &&
    isOpenInAppReadError(path, loadState.message)
  ) {
    return <OpenInAppCard path={path} />;
  }

  if (loadState.status === "error") {
    const ActionIcon = tooLarge ? FolderOpen : RotateCcw;
    return (
      <div className="grid h-full place-items-center p-6">
        <div className="max-w-md text-center">
          <AlertCircle className="mx-auto mb-3 size-5 text-red-400" />
          <p className="text-[13px] text-content">
            Couldn’t open {basename(path)}
          </p>
          <p className="mt-1 text-[12px] leading-5 text-content/50">
            {loadState.message}
          </p>
          {tooLarge && path.startsWith(REMOTE_PATH_PREFIX) ? null : (
            <button
              type="button"
              onClick={() => {
                if (tooLarge) {
                  void revealPath(path).catch((error) =>
                    report(error, "FileEditor.revealPath"),
                  );
                } else {
                  setReloadKey((value) => value + 1);
                }
              }}
              className="mx-auto mt-4 flex h-7 items-center gap-1.5 rounded-md bg-content/10 px-2.5 text-[12px] text-content hover:bg-content/15"
            >
              <ActionIcon className="size-3" strokeWidth={1.75} />
              {tooLarge ? REVEAL_LABEL : "Retry"}
            </button>
          )}
        </div>
      </div>
    );
  }

  return (
    <>
      {conflict && (
        <DiskChangeBar
          kind={conflict.kind}
          fileName={basename(path)}
          dirty={editorRef.current?.dirty() ?? dirtyRef.current}
          busy={resolving || saveState.status === "saving"}
          onReload={() => void reloadDiskCopy()}
          onKeepMine={keepMine}
        />
      )}
      {showDiff && gitDiff?.eolOnly && (
        <p
          role="status"
          className="shrink-0 border-b border-stroke px-3 py-1 text-[12px] text-content/60"
        >
          {gitDiff.kind === "staged" ? "Staged" : "Unstaged"} line-ending
          changes. Line breaks are normalized in this view.
        </p>
      )}
      {markdown || svg || html ? (
        <MarkdownViewShell
          mode={mode}
          onModeChange={(next) => {
            setMode(next);
            if (!showDiff) saveFileViewMode(next);
          }}
          preview={
            markdown ? (
              <FilePreviewSearch
                active={active && mode === "preview"}
                contentVersion={draft}
              >
                <MarkdownDocumentPreview
                  text={draft}
                  metadataLabel="Properties"
                  cwd={cwd}
                  onOpenFile={onOpenFile}
                  documentPath={path}
                />
              </FilePreviewSearch>
            ) : html ? (
              <HtmlPreview
                source={draft}
                path={path}
                cwd={cwd}
                active={visible && mode === "preview"}
                onOpenFile={onOpenFile}
                onReload={() => void reloadFromDisk()}
              />
            ) : (
              <SvgPreview source={draft} />
            )
          }
          source={
            <div className="flex h-full min-h-0 min-w-0 flex-col">
              <CodeMirrorEditor
                key={`${path}:${reloadKey}`}
                path={path}
                commentPath={relativePath}
                value={loadState.content}
                showDiff={showDiff}
                gitOriginal={gitOriginal}
                active={active && mode === "source"}
                navigation={navigation}
                onDirtyChange={dirtyChange}
                onErrorCountChange={errorCountChange}
                onSave={save}
                canAutosave={() => syncCanAutosave(syncRef.current)}
                handleRef={editorRef}
                onStageGit={
                  showDiff && gitDiff?.kind === "unstaged"
                    ? stageGit
                    : undefined
                }
                onDocChange={setDraft}
              />
            </div>
          }
        />
      ) : (
        <CodeMirrorEditor
          key={`${path}:${reloadKey}`}
          path={path}
          commentPath={relativePath}
          value={loadState.content}
          showDiff={showDiff}
          gitOriginal={gitOriginal}
          active={active}
          navigation={navigation}
          onDirtyChange={dirtyChange}
          onErrorCountChange={errorCountChange}
          onSave={save}
          canAutosave={() => syncCanAutosave(syncRef.current)}
          handleRef={editorRef}
          onStageGit={
            showDiff && gitDiff?.kind === "unstaged" ? stageGit : undefined
          }
        />
      )}
      <footer className="flex h-6 shrink-0 items-center border-t border-stroke px-2.5 font-mono text-[10.5px] text-content/40">
        <span className="min-w-0 flex-1 truncate" title={path}>
          {relativePath}
        </span>
        {saveState.status === "saving" ? (
          <span>Saving…</span>
        ) : saveState.status === "saved" ? (
          <span>Saved</span>
        ) : saveState.status === "error" ? (
          <span
            className="max-w-64 truncate text-red-400"
            title={saveState.message}
          >
            Save failed: {saveState.message}
          </span>
        ) : null}
      </footer>
    </>
  );
}

export function CodeMirrorEditor({
  path,
  commentPath,
  value,
  showDiff,
  gitOriginal,
  active,
  navigation,
  onDirtyChange,
  onErrorCountChange,
  onSave,
  canAutosave,
  onStageGit,
  onDocChange,
  handleRef,
  formatOnSave = true,
}: {
  path: string;
  commentPath: string;
  value: string;
  showDiff: boolean;
  gitOriginal: string | null;
  active: boolean;
  navigation?: EditorNavigationRequest | null;
  onDirtyChange: (dirty: boolean) => void;
  onErrorCountChange: (count: number) => void;
  onSave: (content: string) => Promise<void>;
  canAutosave: () => boolean;
  onStageGit?: (contents: string) => Promise<void>;
  onDocChange?: (content: string) => void;
  handleRef?: { current: EditorHandle | null };
  formatOnSave?: boolean;
}) {
  const hostRef = useRef<HTMLDivElement>(null);
  const viewRef = useRef<EditorView | null>(null);
  const savedDocumentRef = useRef<Text | null>(null);
  const dirtyRef = useRef(false);
  const activeRef = useRef(active);
  const onDirtyChangeRef = useRef(onDirtyChange);
  const onErrorCountChangeRef = useRef(onErrorCountChange);
  const onSaveRef = useRef(onSave);
  const canAutosaveRef = useRef(canAutosave);
  const onStageGitRef = useRef(onStageGit);
  const canStage = onStageGit !== undefined;
  const onDocChangeRef = useRef(onDocChange);
  const handleRefRef = useRef(handleRef);
  handleRefRef.current = handleRef;
  const valueRef = useRef(value);
  const navigationTokenRef = useRef<number | undefined>(undefined);
  const pendingNavigationRef = useRef<EditorNavigationRequest | null>(null);
  const gitOriginalRef = useRef(gitOriginal);
  const chunkNavPinnedRef = useRef<number | null>(null);
  const lockOverscroll = useLockOverscroll<HTMLDivElement>();
  const colorScheme = useColorScheme();
  const [chunkNav, setChunkNav] = useState<{
    positions: number[];
    index: number;
    additions: number;
    deletions: number;
  } | null>(null);
  const [commentTarget, setCommentTarget] =
    useState<DiffCommentComposerTarget | null>(null);
  const [selectionTarget, setSelectionTarget] =
    useState<EditorSelectionTarget | null>(null);
  const gitOptions = {
    onStage: canStage
      ? (contents: string) => onStageGitRef.current?.(contents)
      : undefined,
    onComment: setCommentTarget,
  };
  activeRef.current = active;
  onDirtyChangeRef.current = onDirtyChange;
  onErrorCountChangeRef.current = onErrorCountChange;
  onSaveRef.current = onSave;
  canAutosaveRef.current = canAutosave;
  onStageGitRef.current = onStageGit;
  onDocChangeRef.current = onDocChange;
  valueRef.current = value;
  gitOriginalRef.current = gitOriginal;

  const syncChunkNav = useCallback((view: EditorView, fromScroll = true) => {
    const positions = diffNavigablePositions(view);
    const { additions, deletions } = diffLineStatsForView(view);
    if (positions.length === 0) {
      setChunkNav((current) =>
        current && current.positions.length === 0
          ? current
          : {
              positions: [],
              index: 0,
              additions: 0,
              deletions: 0,
            },
      );
      chunkNavPinnedRef.current = null;
      return;
    }
    let index = chunkNavPinnedRef.current;
    if (
      fromScroll ||
      index === null ||
      index < 0 ||
      index >= positions.length
    ) {
      index = diffActiveChunkIndex(view, positions);
    }
    chunkNavPinnedRef.current = index;
    setChunkNav((current) => {
      if (
        current &&
        current.index === index &&
        current.additions === additions &&
        current.deletions === deletions &&
        current.positions.length === positions.length &&
        current.positions.every((pos, i) => pos === positions[i])
      ) {
        return current;
      }
      return { positions, index, additions, deletions };
    });
  }, []);

  const stepChunkNav = useCallback(
    (delta: number) => {
      const view = viewRef.current;
      if (!view || !chunkNav || chunkNav.positions.length === 0) return;
      const next = Math.min(
        chunkNav.positions.length - 1,
        Math.max(0, chunkNav.index + delta),
      );
      if (next === chunkNav.index) return;
      chunkNavPinnedRef.current = next;
      diffScrollToChunk(view, chunkNav.positions[next]);
      setChunkNav({
        positions: chunkNav.positions,
        index: next,
        additions: chunkNav.additions,
        deletions: chunkNav.deletions,
      });
    },
    [chunkNav],
  );

  const setDirty = (nextDirty: boolean) => {
    if (dirtyRef.current === nextDirty) return;
    dirtyRef.current = nextDirty;
    onDirtyChangeRef.current(nextDirty);
  };

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;

    const language = new Compartment();
    let disposed = false;
    let saveGeneration = 0;
    let autosaveTimer = 0;
    let view: EditorView;

    const markDirty = () => {
      const saved = savedDocumentRef.current;
      setDirty(saved ? !view.state.doc.eq(saved) : false);
    };

    const save = (automatic = false) => {
      const retryPendingAutosave = autosaveTimer !== 0 && loadAutosave();
      window.clearTimeout(autosaveTimer);
      const generation = ++saveGeneration;
      void (async () => {
        const before = view.state.doc.toString();
        if (formatOnSave && loadFormatOnSave()) {
          const result = await formatText(
            path,
            before,
            view.state.selection.main.head,
          );
          if (disposed || generation !== saveGeneration) return;

          if (
            result &&
            result.formatted !== before &&
            view.state.doc.toString() === before
          ) {
            replaceEditorDoc(view, result.formatted, {
              selection: {
                anchor: Math.min(
                  Math.max(0, result.cursorOffset),
                  result.formatted.length,
                ),
              },
            });
          }
        }

        const document = view.state.doc;
        if (automatic && !canAutosaveRef.current()) return;
        try {
          await onSaveRef.current(document.toString());
        } catch {
          if (
            retryPendingAutosave &&
            !disposed &&
            generation === saveGeneration &&
            dirtyRef.current
          ) {
            scheduleAutosave();
          }
          return;
        }
        if (disposed || generation !== saveGeneration) return;
        savedDocumentRef.current = document;
        markDirty();
      })();
      return true;
    };

    function scheduleAutosave() {
      window.clearTimeout(autosaveTimer);
      if (!loadAutosave()) return;
      autosaveTimer = window.setTimeout(() => {
        autosaveTimer = 0;
        if (
          dirtyRef.current &&
          loadAutosave() &&
          canAutosaveRef.current()
        ) {
          save(true);
        }
      }, FILE_EDITOR_AUTOSAVE_DELAY_MS);
    }

    view = new EditorView({
      doc: valueRef.current,
      parent: host,
      extensions: [
        minimalSetup,
        showDiff ? editorGitConfig.of(editorGit(gitOptions)) : [],
        // Diff tabs put the fold arrows first so each line number sits right
        // beside its +/- glyph.
        showDiff
          ? [foldGutter(), lineNumbers()]
          : [lineNumbers(), foldGutter()],
        highlightActiveLine(),
        highlightActiveLineGutter(),
        EditorView.lineWrapping,
        wrappedLineIndent,
        language.of([]),
        editorScheme.of(schemeExtensions(isLightScheme() ? "light" : "dark")),
        editorMatching,
        editorTyping(path),
        editorAutocomplete,
        editorLint(path, (count) => onErrorCountChangeRef.current(count)),
        editorScrollbar,
        editorSearch,
        Prec.high(
          keymap.of([
            ...foldKeymap,
            { key: "Mod-s", run: () => save(), preventDefault: true },
            {
              key: "Tab",
              run: (view) => {
                if (
                  completionStatus(view.state) === "active" &&
                  acceptCompletion(view)
                ) {
                  return true;
                }
                return tryExpandEmmet(view) || indentOrInsertTab(view);
              },
              shift: indentLess,
              preventDefault: true,
            },
          ]),
        ),
        EditorView.updateListener.of((update) => {
          if (
            update.transactions.some(
              (tr) =>
                (tr.selection || tr.docChanged) &&
                !tr.annotation(diskReload) &&
                !tr.annotation(sourceNavigation),
            )
          ) {
            pendingNavigationRef.current = null;
          }
          if (update.selectionSet) {
            setSelectionTarget(editorSelectionTarget(update.view, commentPath));
          } else if (update.docChanged) {
            setSelectionTarget(null);
          }
          if (!update.docChanged) return;
          onDocChangeRef.current?.(update.state.doc.toString());
          if (update.transactions.some((tr) => tr.annotation(diskReload))) {
            return;
          }
          markDirty();
          scheduleAutosave();
        }),
        EditorView.domEventHandlers({
          blur: () => {
            pendingNavigationRef.current = null;
          },
        }),
        showDiff
          ? EditorView.updateListener.of((update) => {
              if (!diffNavUpdateRelevant(update)) return;
              chunkNavPinnedRef.current = null;
              syncChunkNav(update.view);
            })
          : [],
      ],
    });
    savedDocumentRef.current = view.state.doc;
    dirtyRef.current = false;
    viewRef.current = view;
    const handle: EditorHandle = {
      text: () => view.state.doc.toString(),
      dirty: () => dirtyRef.current,
      replaceFromDisk: (content) => {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = 0;
        // An in-flight save must not mark the reloaded text dirty/clean.
        saveGeneration += 1;
        if (view.state.doc.toString() !== content) {
          replaceEditorDoc(view, content, {
            annotations: [
              Transaction.addToHistory.of(false),
              diskReload.of(true),
            ],
          });
        }
        savedDocumentRef.current = view.state.doc;
        markDirty();
      },
      markSaved: () => {
        window.clearTimeout(autosaveTimer);
        autosaveTimer = 0;
        savedDocumentRef.current = view.state.doc;
        markDirty();
      },
      save: () => {
        save();
      },
    };
    const handleTarget = handleRefRef.current;
    if (handleTarget) handleTarget.current = handle;
    lockOverscroll(view.scrollDOM as HTMLDivElement);
    if (showDiff) {
      if (gitOriginalRef.current) {
        setGitOriginal(view, gitOriginalRef.current);
      }
      syncChunkNav(view);
    } else {
      setChunkNav({
        positions: [],
        index: 0,
        additions: 0,
        deletions: 0,
      });
    }
    if (activeRef.current) view.focus();

    void languageForPath(path).then((extension) => {
      if (!disposed && extension) {
        view.dispatch({ effects: language.reconfigure(extension) });
      }
    });

    return () => {
      disposed = true;
      window.clearTimeout(autosaveTimer);
      if (handleTarget?.current === handle) handleTarget.current = null;
      onErrorCountChangeRef.current(0);
      lockOverscroll(null);
      viewRef.current = null;
      savedDocumentRef.current = null;
      setChunkNav(null);
      setSelectionTarget(null);
      view.destroy();
    };
  }, [formatOnSave, lockOverscroll, path, showDiff, syncChunkNav]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: editorScheme.reconfigure(schemeExtensions(colorScheme)),
    });
  }, [colorScheme]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !showDiff) return;
    view.dispatch({
      effects: editorGitConfig.reconfigure(editorGit(gitOptions)),
    });
  }, [canStage, showDiff]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !showDiff) return;
    let changed = false;
    preserveEditorViewport(view, () => {
      changed = setGitOriginal(view, gitOriginal);
    });
    if (!changed) return;
    chunkNavPinnedRef.current = null;
    syncChunkNav(view);
  }, [gitOriginal, showDiff, syncChunkNav]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || !showDiff) return;
    const onScroll = () => {
      chunkNavPinnedRef.current = null;
      syncChunkNav(view);
    };
    view.scrollDOM.addEventListener("scroll", onScroll, { passive: true });
    return () => view.scrollDOM.removeEventListener("scroll", onScroll);
  }, [showDiff, syncChunkNav, path]);

  useEffect(() => {
    const view = viewRef.current;
    if (!view || dirtyRef.current) return;
    if (view.state.doc.toString() === value) return;
    replaceEditorDoc(view, value, {
      annotations: [Transaction.addToHistory.of(false), diskReload.of(true)],
    });
    savedDocumentRef.current = view.state.doc;
    setDirty(false);
    if (showDiff) {
      chunkNavPinnedRef.current = null;
      syncChunkNav(view);
    }
  }, [showDiff, syncChunkNav, value]);

  useEffect(() => {
    if (!navigation) {
      pendingNavigationRef.current = null;
      return;
    }
    if (navigationTokenRef.current !== navigation.token) {
      navigationTokenRef.current = navigation.token;
      pendingNavigationRef.current = navigation;
    }
    const pending = pendingNavigationRef.current;
    if (!pending) return;
    const view = viewRef.current;
    if (!view) return;

    let cancelled = false;
    const run = () => {
      if (cancelled || pendingNavigationRef.current !== pending) return;
      revealNavigation(view, pending);
      // Retry a clamped location only while its line has not arrived and
      // the user has not moved the caret, edited the file, or left the editor.
      if (pending.line <= view.state.doc.lines) {
        pendingNavigationRef.current = null;
      }
    };
    requestAnimationFrame(() => requestAnimationFrame(run));

    return () => {
      cancelled = true;
    };
  }, [navigation, value]);

  useEffect(() => {
    if (!active) return;
    const view = viewRef.current;
    if (!view) return;
    view.requestMeasure();
    const activeEl = document.activeElement;
    if (
      activeEl &&
      view.dom.contains(activeEl) &&
      activeEl !== view.contentDOM
    ) {
      return;
    }
    view.focus();
  }, [active, path]);

  useEffect(() => {
    if (!active) setSelectionTarget(null);
  }, [active]);

  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden">
        {showDiff ? (
          <DiffChunkNav
            index={chunkNav?.index ?? 0}
            total={chunkNav?.positions.length ?? 0}
            additions={chunkNav?.additions ?? 0}
            deletions={chunkNav?.deletions ?? 0}
            onPrev={() => stepChunkNav(-1)}
            onNext={() => stepChunkNav(1)}
          />
        ) : null}
        <div ref={hostRef} className="min-h-0 flex-1" />
      </div>
      {commentTarget ? (
        <DiffCommentComposer
          path={commentPath}
          target={commentTarget}
          onDismiss={() => setCommentTarget(null)}
        />
      ) : null}
      <EditorSelectionMenu
        selection={selectionTarget}
        onDismiss={() => setSelectionTarget(null)}
      />
    </>
  );
}

function editorSelectionTarget(
  view: EditorView,
  path: string,
): EditorSelectionTarget | null {
  if (view.state.selection.ranges.length !== 1) return null;
  const selection = view.state.selection.main;
  if (selection.empty) return null;

  const text = view.state.sliceDoc(selection.from, selection.to);
  if (!text.trim()) return null;
  const coordinates = view.coordsAtPos(
    selection.head,
    selection.head === selection.from ? 1 : -1,
  );
  if (!coordinates) return null;

  const viewport = view.scrollDOM.getBoundingClientRect();
  if (
    coordinates.bottom < viewport.top ||
    coordinates.top > viewport.bottom ||
    coordinates.right < viewport.left ||
    coordinates.left > viewport.right
  ) {
    return null;
  }

  const lastSelectedPosition = Math.max(selection.from, selection.to - 1);
  return {
    path,
    startLine: view.state.doc.lineAt(selection.from).number,
    endLine: view.state.doc.lineAt(lastSelectedPosition).number,
    anchor: new DOMRect(
      coordinates.left,
      coordinates.top,
      Math.max(1, coordinates.right - coordinates.left),
      Math.max(1, coordinates.bottom - coordinates.top),
    ),
  };
}

function DiffChunkNav({
  index,
  total,
  additions,
  deletions,
  onPrev,
  onNext,
}: {
  index: number;
  total: number;
  additions: number;
  deletions: number;
  onPrev: () => void;
  onNext: () => void;
}) {
  return (
    <header
      className="flex h-8 shrink-0 items-center justify-between gap-3 border-b border-stroke px-3 pr-1"
      role="toolbar"
      aria-label="Jump between changes"
    >
      <DiffChunkStat additions={additions} deletions={deletions} />
      <div className="flex items-center gap-0.5">
        <button
          type="button"
          title="Previous change"
          aria-label="Previous change"
          disabled={total === 0 || index <= 0}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onPrev}
          className="grid size-6 place-items-center rounded text-content/70 hover:bg-content/10 hover:text-content disabled:opacity-35"
        >
          <ChevronUp className="size-3.5" strokeWidth={1.75} />
        </button>
        <span className="min-w-10 px-0.5 text-center font-mono text-[10.5px] font-medium tabular-nums text-content/55 select-none">
          {total === 0 ? "0/0" : `${index + 1}/${total}`}
        </span>
        <button
          type="button"
          title="Next change"
          aria-label="Next change"
          disabled={total === 0 || index >= total - 1}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onNext}
          className="grid size-6 place-items-center rounded text-content/70 hover:bg-content/10 hover:text-content disabled:opacity-35"
        >
          <ChevronDown className="size-3.5" strokeWidth={1.75} />
        </button>
      </div>
    </header>
  );
}

function DiffChunkStat({
  additions,
  deletions,
}: {
  additions: number;
  deletions: number;
}) {
  if (additions <= 0 && deletions <= 0) {
    return <span className="min-w-0 flex-1" />;
  }
  return (
    <span className="flex min-w-0 shrink-0 items-center gap-1.5 font-sans text-[11px] font-semibold tabular-nums">
      {additions > 0 ? (
        <span className="text-diff-add-fg">+{formatInteger(additions)}</span>
      ) : null}
      {deletions > 0 ? (
        <span className="text-diff-del-fg">-{formatInteger(deletions)}</span>
      ) : null}
    </span>
  );
}

function revealNavigation(view: EditorView, target: EditorNavigation) {
  const lineNumber = Math.min(Math.max(1, target.line), view.state.doc.lines);
  const line = view.state.doc.line(lineNumber);
  const column = Math.max(1, target.column ?? 1);
  const anchor = Math.min(line.from + column - 1, line.to);
  view.dispatch({
    selection: { anchor },
    effects: EditorView.scrollIntoView(anchor, { y: "center" }),
    annotations: sourceNavigation.of(true),
  });
  view.focus();
}

const diskReload = Annotation.define<boolean>();
const sourceNavigation = Annotation.define<boolean>();

function indentOrInsertTab(view: EditorView): boolean {
  const { state, dispatch } = view;
  if (state.readOnly) return false;
  if (state.selection.ranges.some((range) => !range.empty)) {
    return indentMore(view);
  }

  const unit = state.facet(indentUnit);
  if (unit === "\t") {
    dispatch(
      state.update(state.replaceSelection("\t"), {
        scrollIntoView: true,
        userEvent: "input",
      }),
    );
    return true;
  }

  const width = getIndentUnit(state);
  dispatch(
    state.update(
      state.changeByRange((range) => {
        const line = state.doc.lineAt(range.head);
        const column = countColumn(
          line.text.slice(0, range.head - line.from),
          state.tabSize,
        );
        const insert = " ".repeat(width - (column % width) || width);
        return {
          changes: { from: range.head, insert },
          range: EditorSelection.cursor(range.head + insert.length),
        };
      }),
      { scrollIntoView: true, userEvent: "input" },
    ),
  );
  return true;
}

type LineRange = { from: number; to: number };

const wrappedLineIndent = StateField.define<DecorationSet>({
  create(state) {
    return Decoration.set(
      indentDecorations(state, [{ from: 0, to: state.doc.length }]),
      true,
    );
  },
  update(decorations, transaction) {
    if (!transaction.docChanged) return decorations;
    const ranges: LineRange[] = [];
    transaction.changes.iterChangedRanges((_fromA, _toA, fromB, toB) => {
      const from = transaction.state.doc.lineAt(fromB).from;
      const to = transaction.state.doc.lineAt(toB).to;
      ranges.push({ from, to });
    });
    const changedLines = mergeLineRanges(ranges);
    return decorations.map(transaction.changes).update({
      filter: (from) =>
        !changedLines.some((range) => from >= range.from && from <= range.to),
      add: indentDecorations(transaction.state, changedLines),
      sort: true,
    });
  },
  provide: (field) => EditorView.decorations.from(field),
});

function indentDecorations(state: EditorState, ranges: LineRange[]) {
  const decorations = [];
  for (const range of ranges) {
    let line = state.doc.lineAt(range.from);
    while (line.from <= range.to) {
      const columns = leadingIndentColumns(line.text, state.tabSize);
      if (columns > 0) {
        const indent = Math.min(columns, 40);
        decorations.push(
          Decoration.line({
            attributes: {
              class: "cm-wrapped-indent",
              style: `padding-left: calc(${indent}ch + 6px); text-indent: -${indent}ch`,
            },
          }).range(line.from),
        );
      }
      if (line.number >= state.doc.lines) break;
      line = state.doc.line(line.number + 1);
    }
  }
  return decorations;
}

function leadingIndentColumns(text: string, tabSize: number): number {
  let columns = 0;
  for (const character of text) {
    if (character === " ") {
      columns += 1;
    } else if (character === "\t") {
      columns += tabSize - (columns % tabSize);
    } else {
      break;
    }
  }
  return columns;
}

function mergeLineRanges(ranges: LineRange[]): LineRange[] {
  const sorted = [...ranges].sort((a, b) => a.from - b.from);
  const merged: LineRange[] = [];
  for (const range of sorted) {
    const previous = merged[merged.length - 1];
    if (previous && range.from <= previous.to + 1) {
      previous.to = Math.max(previous.to, range.to);
    } else {
      merged.push({ ...range });
    }
  }
  return merged;
}

/**
 * SVG is text, so it stays editable in CodeMirror and renders through an
 * `<img>` rather than inline. In that context the webview runs no script and
 * fetches no external reference the document asks for, which is what makes it
 * safe to preview a file the agent may have just written.
 */
function SvgPreview({ source }: { source: string }) {
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    const next = URL.createObjectURL(
      new Blob([source], { type: "image/svg+xml" }),
    );
    setUrl(next);
    return () => URL.revokeObjectURL(next);
  }, [source]);

  if (!url) return null;
  return (
    <div className="grid h-full place-items-center overflow-auto p-6">
      <img src={url} alt="" className="max-h-full max-w-full object-contain" />
    </div>
  );
}

function isSvgPath(path: string): boolean {
  return basename(path).toLowerCase().endsWith(".svg");
}

function isMarkdownPath(path: string): boolean {
  const name = basename(path).toLowerCase();
  const extension = name.includes(".") ? name.slice(name.lastIndexOf(".")) : "";
  return [".md", ".mdx", ".markdown"].includes(extension);
}

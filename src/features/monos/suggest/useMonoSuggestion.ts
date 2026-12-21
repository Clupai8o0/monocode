import { invoke } from "@tauri-apps/api/core";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { projectKey } from "../../../shared/lib/paths";
import {
  loadProjectAccess,
  subscribeOperatorPolicy,
} from "../../agent-app/data/operatorPolicyStore";
import { isLocalProject } from "../../projects/model/recents";
import { subscribeGitChanged } from "../../../platform/tauri/fs";
import { getComposerDraft, setComposerDraft } from "../../sessions/model/draftCache";
import { appendDraftLine, requestAddToChat } from "../../sessions/model/quoteDraft";
import { sessionWorkCwd, type Session } from "../../sessions/model/session";
import { loadMonosEnabled, subscribeMonosEnabled } from "../../settings/model/settings";
import {
  listWorktrees,
  worktreeSessionIds,
  type Worktree,
} from "../../source-control/model/worktrees";
import {
  addMonoProject,
  findMono,
  isMonoSession,
  monoWorksOn,
  subscribeMonos,
} from "../model/mono";
import { isHabitRun } from "../model/monoHabits";
import { isPastMonoChat } from "../model/monoPastChats";
import {
  pickMonoSuggestion,
  readMonoSnoozes,
  snoozeMonoSuggestion,
  subscribeMonoSnoozes,
  type MonoSuggestion,
  type ProjectSigns,
} from "./monoSuggestions";

const DAY = 86_400_000;

function cachedRead<T>(ttl: number, read: (path: string) => Promise<T>) {
  const cache = new Map<string, { until: number; result: Promise<T | null> }>();
  return (path: string, fresh = false) => {
    const key = projectKey(path);
    const now = Date.now();
    if (fresh) cache.delete(key);
    for (const [id, entry] of cache) {
      if (entry.until <= now) cache.delete(id);
    }
    const cached = cache.get(key);
    if (cached) return cached.result;
    const entry = {
      until: Infinity,
      result: read(path)
        .catch(() => null)
        .finally(() => {
          entry.until = Date.now() + ttl;
        }),
    };
    cache.set(key, entry);
    return entry.result;
  };
}

const readSigns = cachedRead(60_000, (project) =>
  invoke<ProjectSigns>("project_signs", { project }),
);
const readTrees = cachedRead(
  600_000,
  async (project) => (await listWorktrees(project, "all")).worktrees,
);

function isStray(tree: Worktree, sessions: readonly Session[]) {
  if (tree.isMain || tree.locked) return false;
  return (
    tree.missing ||
    tree.prunable ||
    (tree.dirty === false &&
      tree.unpushed === 0 &&
      worktreeSessionIds(tree, sessions).length === 0)
  );
}

function normalChat(session: Session) {
  return (
    !session.busy &&
    !session.runtimeBusy &&
    !session.ephemeral &&
    !session.inboxAsk &&
    !session.orchestrationLeadId &&
    !session.habitDelegation?.clientOnly &&
    !session.habitTurn?.clientOnly &&
    !session.worktreeRemoved &&
    !session.worktreePreparing &&
    !session.monoTranscript &&
    !isMonoSession(session.id) &&
    !isHabitRun(session.id) &&
    !isPastMonoChat(session.id)
  );
}

async function canSuggest(project: string, checkout: string) {
  try {
    const access = await loadProjectAccess(project, undefined, checkout);
    return !access.client;
  } catch {
    return false;
  }
}

/** Resolves false when another view took over before the Mono opened. */
export type OpenSuggestedMono = (
  monoId: string,
  prompt: string,
) => void | Promise<boolean>;

export function draftMonoSuggestion(sessionId: string, prompt: string) {
  const draft = getComposerDraft(sessionId) ?? "";
  setComposerDraft(sessionId, appendDraftLine(draft, prompt));
  // A previously opened Mono may still have a mounted input with its own text.
  requestAddToChat(prompt, "line", sessionId);
}

type Input = (
  | { place: "chat"; session: Session; visible: boolean; remote: boolean }
  | { place: "home"; project: string; liveSessions?: readonly Session[] }
) & { onOpenMono?: OpenSuggestedMono };

export function useMonoSuggestion(input: Input) {
  const { place, onOpenMono } = input;
  const project = input.place === "home" ? input.project : input.session.cwd;
  const checkout = input.place === "home" ? project : sessionWorkCwd(input.session);
  const sessionId = input.place === "chat" ? input.session.id : undefined;
  const hasMessages = input.place === "chat" && input.session.blocks.length > 0;
  const enabled = useSyncExternalStore(subscribeMonosEnabled, loadMonosEnabled);
  const active =
    !!onOpenMono &&
    enabled &&
    isLocalProject(project) &&
    isLocalProject(checkout) &&
    (input.place === "home" || (input.visible && !input.remote && normalChat(input.session)));

  const live = useRef<readonly Session[]>([]);
  if (input.place === "home") live.current = input.liveSessions ?? [];
  const [suggestion, setSuggestion] = useState<MonoSuggestion | null>(null);
  const pickCurrent = useRef<(() => Promise<MonoSuggestion | null>) | null>(null);
  const draftChanged = useRef<(() => void) | null>(null);

  useLayoutEffect(() => {
    if (!active) return;
    let version = 0;
    let allowed = false;
    let signs: ProjectSigns | null = null;
    let trees: Worktree[] | null = null;
    let treeRequest: ReturnType<typeof readTrees> | undefined;
    const readDraft = () => (sessionId ? (getComposerDraft(sessionId) ?? "") : "");
    let draft = readDraft();
    let prev: MonoSuggestion | null = null;
    let timer: ReturnType<typeof setTimeout> | undefined;

    function pick(text: string) {
      if (!allowed) return null;
      return pickMonoSuggestion({
        project,
        checkout,
        place,
        hasMessages,
        draft: text,
        signs:
          signs && trees
            ? {
                ...signs,
                strayWorktrees: trees.filter((tree) => isStray(tree, live.current)).length,
              }
            : signs,
        snoozed: readMonoSnoozes(),
        now: Date.now(),
      });
    }

    function refresh() {
      const next = pick(draft);
      if (
        prev?.kind !== next?.kind ||
        prev?.monoId !== next?.monoId ||
        prev?.text !== next?.text ||
        prev?.action !== next?.action ||
        prev?.mascot !== next?.mascot ||
        prev?.color !== next?.color
      ) {
        prev = next;
        setSuggestion(next);
      }
    }

    // Check access and the project again, including edits made during the debounce.
    pickCurrent.current = async () => {
      const request = version;
      const ok = await canSuggest(project, checkout);
      if (request !== version) return null;
      if (!ok) {
        allowed = false;
        refresh();
        return null;
      }
      const stray = prev?.kind === "stray-worktrees";
      // Kept for the next focus too, or it would bring the old count back.
      if (stray) treeRequest = readTrees(project, true);
      const [nowSigns, nowTrees] = await Promise.all([
        readSigns(checkout, true),
        stray ? treeRequest! : trees,
      ]);
      if (request !== version) return null;
      signs = nowSigns;
      if (stray) trees = nowTrees;
      refresh();
      return pick(readDraft());
    };

    async function load(fresh = false) {
      const request = ++version;
      const ok = await canSuggest(project, checkout);
      if (request !== version) return;
      allowed = ok;
      if (!allowed) {
        refresh();
        return;
      }
      if (place === "home") {
        treeRequest ??= readTrees(project);
        void treeRequest.then((result) => {
          if (request !== version) return;
          trees = result;
          refresh();
        });
      }
      const result = await readSigns(checkout, fresh);
      if (request !== version) return;
      signs = result;
      refresh();
    }

    if (sessionId) {
      draftChanged.current = () => {
        clearTimeout(timer);
        timer = setTimeout(() => {
          const next = readDraft();
          if (next === draft) return;
          draft = next;
          refresh();
        }, 400);
      };
    }
    void load();
    const onFocus = () => void load();
    window.addEventListener("focus", onFocus);
    // A resolved conflict takes its chip away. Bursts of git events count once.
    let gitTimer: ReturnType<typeof setTimeout> | undefined;
    const stopGit = subscribeGitChanged(() => {
      clearTimeout(gitTimer);
      gitTimer = setTimeout(() => void load(true), 1000);
    }, checkout);
    const stopPolicy = subscribeOperatorPolicy(() => {
      allowed = false;
      refresh();
      void load();
    });
    const stopRoster = subscribeMonos(refresh);
    const stopSnoozes = subscribeMonoSnoozes(refresh);
    return () => {
      version++;
      window.removeEventListener("focus", onFocus);
      stopGit();
      clearTimeout(gitTimer);
      stopPolicy();
      stopRoster();
      stopSnoozes();
      clearTimeout(timer);
      draftChanged.current = null;
      pickCurrent.current = null;
      if (prev) setSuggestion(null);
    };
  }, [active, project, checkout, place, sessionId, hasMessages]);

  async function ask() {
    if (!onOpenMono || !suggestion) return;
    const current = await pickCurrent.current?.();
    if (current?.kind !== suggestion.kind || current.monoId !== suggestion.monoId) return;
    const mono = findMono(current.monoId);
    if (!mono) return;
    if ((await onOpenMono(mono.id, current.prompt)) === false) return;
    if (!monoWorksOn(mono, project)) addMonoProject(mono.id, project);
    snoozeMonoSuggestion(current.kind, project, DAY);
  }

  function dismiss() {
    if (suggestion) snoozeMonoSuggestion(suggestion.kind, project, 14 * DAY);
  }

  return {
    chip: active && suggestion ? { suggestion, ask, dismiss } : null,
    onDraftChange: () => draftChanged.current?.(),
  };
}

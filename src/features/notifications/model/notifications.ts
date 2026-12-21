import { invoke } from "@tauri-apps/api/core";
import { HARNESS_TITLE, sessionDisplayTitle, type Session } from "../../sessions/model/session";
import { loadSoundsEnabled, playCue } from "../../settings/model/sounds";
import {
  allowsProjectNotification,
  type NotificationSubject,
} from "./notificationPreferences";
import { monoReplyText } from "../../monos/model/monoReaction";
import { knownNotificationProject } from "./notificationProjects";

const KEY = "monocode.notifications";

/** Off until the user opts in; enabling asks the OS for permission. */
export const NOTIFICATIONS_DEFAULT = false;

export const NOTIFICATIONS_CHANGE_EVENT = "monocode:notifications-change";

/** Rust emits this with the session id when a notification is clicked. */
export const NOTIFICATION_CLICK_EVENT = "monocode:notification-click";

export type NotificationPermission =
  "prompt" | "granted" | "denied" | "unsupported";

export function loadNotificationsEnabled(): boolean {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw == null) return NOTIFICATIONS_DEFAULT;
    return raw === "1" || raw === "true";
  } catch {
    return NOTIFICATIONS_DEFAULT;
  }
}

export function saveNotificationsEnabled(value: boolean) {
  try {
    localStorage.setItem(KEY, value ? "1" : "0");
  } catch {
    // private mode / quota
  }
  if (typeof window === "undefined") return;
  window.dispatchEvent(
    new CustomEvent<boolean>(NOTIFICATIONS_CHANGE_EVENT, { detail: value }),
  );
}

let permission: NotificationPermission = "prompt";

/** Last permission the OS reported; refreshed by the probes below. */
export function cachedNotificationPermission(): NotificationPermission {
  return permission;
}

export async function probeNotificationPermission(): Promise<NotificationPermission> {
  try {
    permission = await invoke<NotificationPermission>(
      "notification_permission",
    );
  } catch {
    permission = "unsupported";
  }
  return permission;
}

/** Shows the OS prompt when undecided; otherwise reports the current state. */
export async function requestNotificationPermission(): Promise<NotificationPermission> {
  try {
    permission = await invoke<NotificationPermission>(
      "request_notification_permission",
    );
  } catch {
    permission = "unsupported";
  }
  return permission;
}

export function openNotificationSettings(): Promise<void> {
  return invoke<void>("open_notification_settings");
}

/**
 * Tracked from Tauri's focus event rather than `document.hasFocus()`, which
 * WKWebView keeps reporting true after the window drops to the background.
 */
let windowFocused =
  typeof document !== "undefined" ? document.hasFocus() : true;

const windowFocusListeners = new Set<() => void>();

export function setWindowFocused(focused: boolean) {
  if (windowFocused === focused) return;
  windowFocused = focused;
  for (const listener of [...windowFocusListeners]) listener();
}

/** Whether the app window has focus, as last reported by Tauri. */
export function isWindowFocused(): boolean {
  return windowFocused;
}

export function subscribeWindowFocused(listener: () => void): () => void {
  windowFocusListeners.add(listener);
  return () => {
    windowFocusListeners.delete(listener);
  };
}

/**
 * A banner only earns its place while the user is looking elsewhere: another
 * app, or another session. The transcript already shows the change on the
 * session that is on screen.
 */
export function shouldNotify({
  enabled,
  permission,
  windowFocused,
  sessionVisible,
}: {
  enabled: boolean;
  permission: NotificationPermission;
  windowFocused: boolean;
  sessionVisible: boolean;
}): boolean {
  if (!enabled || (windowFocused && sessionVisible)) return false;
  return permission === "granted" || permission === "prompt";
}

export type InputNotificationEvent = {
  kind: "approval" | "question";
  requestId: number;
};
/** Slot 5: a failed turn or a usage limit (from the needs-you model). */
export type AttentionNotificationEvent = {
  kind: "failed" | "limit";
  /** Plain-language reason, e.g. the runtime failure's message. */
  message?: string;
};
export type NotificationEvent =
  | "finished"
  | InputNotificationEvent
  | AttentionNotificationEvent;

type PendingInputNotification = {
  session: Session;
  event: InputNotificationEvent;
};

/** Track each request, including a new request in an already-waiting session. */
export function pendingInputNotifications(
  sessions: Session[],
): Map<string, PendingInputNotification> {
  const pending = new Map<string, PendingInputNotification>();
  for (const session of sessions) {
    if (session.inboxAsk) continue;
    for (const block of session.blocks) {
      if (block.approval && !block.approval.decided) {
        pending.set(
          JSON.stringify([session.id, "approval", block.approval.requestId]),
          {
            session,
            event: { kind: "approval", requestId: block.approval.requestId },
          },
        );
      }
    }
    if (session.pendingQuestion) {
      pending.set(
        JSON.stringify([
          session.id,
          "question",
          session.pendingQuestion.requestId,
        ]),
        {
          session,
          event: {
            kind: "question",
            requestId: session.pendingQuestion.requestId,
          },
        },
      );
    }
  }
  return pending;
}

/** App name, then the session title, then the reply itself. */
export type NotificationText = {
  title: string;
  subtitle: string;
  body: string;
};

const BODY_MAX = 240;

export function notificationText(
  session: Session,
  event: NotificationEvent,
): NotificationText {
  const title = "MonoCode";
  const subtitle = sessionDisplayTitle(session.title, session.harness);
  const harness = HARNESS_TITLE[session.harness];
  if (event !== "finished") {
    if (event.kind === "failed" || event.kind === "limit") {
      const fallback =
        event.kind === "failed"
          ? `${harness} turn failed`
          : `${harness} hit its usage limit`;
      return { title, subtitle, body: clip(event.message || fallback) };
    }
    if (event.kind === "question") {
      const question =
        session.pendingQuestion?.requestId === event.requestId
          ? session.pendingQuestion
          : undefined;
      const prompt = question?.title || question?.questions[0]?.prompt;
      return {
        title,
        subtitle,
        body: clip(prompt || `${harness} has a question for you`),
      };
    }
    const requestId = "requestId" in event ? event.requestId : undefined;
    const pending = session.blocks.find(
      (block) =>
        block.approval !== undefined &&
        block.approval.requestId === requestId &&
        !block.approval.decided,
    );
    const what = pending?.tool?.title || pending?.text;
    return {
      title,
      subtitle,
      body: clip(what ? `Approve: ${what}` : `${harness} needs your approval`),
    };
  }
  const reply = [...session.blocks]
    .reverse()
    .find((block) => block.role === "assistant" && block.text.trim());
  return {
    title,
    subtitle,
    body: clip((reply && monoReplyText(reply.text)) || `${harness} finished`),
  };
}

/** First paragraph, whitespace collapsed; macOS wraps and truncates the rest. */
function clip(text: string): string {
  const paragraph =
    text
      .split(/\n\s*\n/)
      .map((part) => part.replace(/\s+/g, " ").trim())
      .find((part) => part.length > 0) ?? "";
  return paragraph.length > BODY_MAX
    ? `${paragraph.slice(0, BODY_MAX - 1)}…`
    : paragraph;
}

/**
 * Sends the banner when policy allows. Resolves true once the OS accepted it
 * so callers can skip the in-app cue: the OS sound stands in for it. A
 * rejected dispatch resolves false so the cue still plays.
 */
export async function notifySession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
): Promise<boolean> {
  if (session.inboxAsk) return false;
  const occurredAt = Date.now();
  const project = knownNotificationProject(session.cwd);
  if (!project) return false;
  return notifyProjectSession(session, event, sessionVisible, {
    projectId: project.id,
    category: event === "finished" ? "agentFinished" : "agentInput",
    occurredAt,
  });
}

/** Turn ends already announced, so two turn-end paths banner once (slot 5). */
const announcedTurnEnds = new Set<string>();
const ANNOUNCED_TURN_ENDS_MAX = 200;

/**
 * Key of the turn a "finished" banner is about: the session and its last
 * block. Both turn-end paths see the same last block for one turn.
 */
export function turnEndKey(session: Pick<Session, "id" | "blocks">): string {
  const last = session.blocks[session.blocks.length - 1];
  return `${session.id}|${last?.id ?? ""}|${session.blocks.length}`;
}

/** True the first time a turn end is claimed; false for a repeat. */
export function claimTurnEnd(key: string): boolean {
  if (announcedTurnEnds.has(key)) return false;
  announcedTurnEnds.add(key);
  if (announcedTurnEnds.size > ANNOUNCED_TURN_ENDS_MAX) {
    const oldest = announcedTurnEnds.values().next().value;
    if (oldest !== undefined) announcedTurnEnds.delete(oldest);
  }
  return true;
}

export function announceSessionFinished(
  session: Session,
  sessionVisible: boolean,
): Promise<void> {
  if (!claimTurnEnd(turnEndKey(session))) return Promise.resolve();
  return announceSession(session, "finished", sessionVisible);
}

/**
 * Slot 5: a banner for a needs-you case lighting up (or, with `again`, once
 * more after it waited 5 minutes).
 */
export function announceSessionNeeds(
  session: Session,
  event: InputNotificationEvent | AttentionNotificationEvent,
  sessionVisible: boolean,
  again = false,
): Promise<void> {
  return announceSession(session, event, sessionVisible, again);
}

export function announceSessionInput(
  session: Session,
  event: InputNotificationEvent,
  sessionVisible: boolean,
): Promise<void> {
  return announceSession(session, event, sessionVisible);
}

/** One policy decision covers both the OS banner and its in-app sound fallback. */
async function announceSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  again = false,
): Promise<void> {
  if (session.inboxAsk) return;
  noteBannerForSmoke(event, again);
  const occurredAt = Date.now();
  const project = knownNotificationProject(session.cwd);
  if (!project) return;
  const finished = event === "finished";
  const subject: NotificationSubject = {
    projectId: project.id,
    category: finished ? "agentFinished" : "agentInput",
    occurredAt,
  };
  const sent = await notifyProjectSession(
    session,
    event,
    sessionVisible,
    subject,
    again,
  );
  if (!sent) playCue(finished ? "turnFinished" : "inputRequested", subject);
}

async function notifyProjectSession(
  session: Session,
  event: NotificationEvent,
  sessionVisible: boolean,
  subject: NotificationSubject,
  again = false,
): Promise<boolean> {
  if (!allowsProjectNotification(subject)) return false;
  const decision = shouldNotify({
    enabled: loadNotificationsEnabled(),
    permission,
    windowFocused,
    sessionVisible,
  });
  if (!decision) return false;
  const text = notificationText(session, event);
  const { title, body } = text;
  const subtitle = again ? `Still needs you · ${text.subtitle}` : text.subtitle;
  return showBanner(session.id, { title, subtitle, body });
}

/** App alerts have their own preference and never prompt for OS permission. */
export async function notifyApp({ id, ...text }: NotificationText & { id: string }): Promise<boolean> {
  if (windowFocused || await probeNotificationPermission() !== "granted" || isWindowFocused()) return false;
  return showBanner(id, text);
}

async function showBanner(sessionId: string, { title, subtitle, body }: NotificationText): Promise<boolean> {
  try {
    await invoke("show_notification", {
      sessionId,
      title,
      subtitle,
      body,
      sound: loadSoundsEnabled(),
    });
    return true;
  } catch {
    return false;
  }
}

/**
 * Smoke builds count alerts (banner or its sound) per kind, so a smoke run can prove a
 * case sent one banner (the OS banner itself can't be read back).
 */
const bannerCounts = new Map<string, number>();

export function noteBannerForSmoke(event: NotificationEvent | "health", again: boolean): void {
  const kind = typeof event === "string" ? event : event.kind;
  const key = again ? `${kind}-again` : kind;
  bannerCounts.set(key, (bannerCounts.get(key) ?? 0) + 1);
}

/** Banner decisions so far, per kind ("approval", "failed-again", ...). */
export function bannerCountsForSmoke(): ReadonlyMap<string, number> {
  return bannerCounts;
}

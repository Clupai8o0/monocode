import { CircleAlert } from "../../../shared/ui/icons";
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { projectName } from "../../../shared/lib/paths";
import { allowsProjectNotification } from "../../notifications/model/notificationPreferences";
import { knownNotificationProject } from "../../notifications/model/notificationProjects";
import { useProjectNotificationPreferences } from "../../notifications/hooks/useProjectNotificationPreferences";
import type { ApprovalDecision } from "../../../integrations/harness";
import type { PendingApprovalNotice } from "../../notifications/model/approvalToast";
import { LAYER } from "../../../shared/lib/layers";
import {
  HARNESS_TITLE,
  sessionDisplayTitle,
  type Session,
} from "../model/session";
import { HarnessIcon } from "./HarnessIcon";

type Notice = PendingApprovalNotice & { session: Session };

type Props = {
  notices: Notice[];
  topOffset?: number;
  onFocusSession: (sessionId: string) => void;
  onApproval: (
    sessionId: string,
    requestId: number,
    decision: ApprovalDecision,
  ) => void;
};

export function ApprovalToasts({
  notices,
  onFocusSession,
  onApproval,
  topOffset = 12,
}: Props) {
  useProjectNotificationPreferences();
  if (notices.length === 0) return null;

  return createPortal(
    <div
      aria-live="polite"
      style={{ zIndex: LAYER.toast, top: topOffset }}
      className="pointer-events-none fixed right-3 flex w-[min(360px,calc(100vw-24px))] flex-col gap-2"
    >
      {notices.map((notice) => (
        <ProjectApprovalToast
          key={`${notice.sessionId}:${notice.kind}:${notice.requestId}`}
          notice={notice}
          onFocusSession={onFocusSession}
          onApproval={onApproval}
        />
      ))}
    </div>,
    document.body,
  );
}

function ProjectApprovalToast(props: {
  notice: Notice;
  onFocusSession: Props["onFocusSession"];
  onApproval: Props["onApproval"];
}) {
  const path = props.notice.session.cwd;
  // The keyed gate stays mounted even while hidden. Resuming notifications
  // must not turn a pending request into a new popup.
  const [occurredAt] = useState(Date.now);
  const project = knownNotificationProject(path);

  if (
    !project ||
    !allowsProjectNotification({
      projectId: project.id,
      category: "agentInput",
      occurredAt,
    })
  )
    return null;
  return <ApprovalToastCard {...props} />;
}

function ApprovalToastCard({
  notice,
  onFocusSession,
  onApproval,
}: {
  notice: Notice;
  onFocusSession: (sessionId: string) => void;
  onApproval: Props["onApproval"];
}) {
  const { session, label, requestId } = notice;
  const title = sessionDisplayTitle(session.title, session.harness);
  const harness = HARNESS_TITLE[session.harness];
  const [expanded, setExpanded] = useState(false);
  // Offer "Show all" when the three-line clamp actually cuts the text; the
  // length check covers layouts that report no size (tests, hidden toasts).
  const labelRef = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  useLayoutEffect(() => {
    const node = labelRef.current;
    if (!node || expanded) return;
    setClipped(node.scrollHeight > node.clientHeight + 1);
  }, [expanded, label]);
  const showExpand =
    !expanded &&
    (clipped || label.length > 180 || label.split("\n").length > 3);
  const footerMeta = useMemo(() => {
    const parts = [projectName(session.cwd)];
    if (session.branch?.trim()) parts.push(session.branch.trim());
    parts.push(harness);
    return parts.join(" · ");
  }, [session.branch, session.cwd, harness]);

  const openSession = () => onFocusSession(session.id);

  return (
    <article
      className="approval-toast pointer-events-auto overflow-hidden rounded-xl border border-content/20 border-dashed bg-content/10 shadow-xl backdrop-blur-xl"
      role="status"
    >
      <div className="flex flex-col gap-2 px-3.5 py-3">
        <button
          type="button"
          onClick={openSession}
          className="flex w-full items-center gap-2 text-left hover:opacity-90"
        >
          <HarnessIcon harness={session.harness} className="size-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-[13px] font-semibold leading-snug text-content">
            {title}
          </span>
          <span className="flex shrink-0 items-center gap-1 text-[11px] text-amber-400">
            <CircleAlert className="size-3.5" strokeWidth={1.75} />
            <span>{notice.kind === "question" ? "Question" : "Approval"}</span>
          </span>
        </button>
        <div>
          <p
            ref={labelRef}
            className={`text-[12px] leading-relaxed text-content/70 ${
              expanded
                ? "max-h-60 overflow-y-auto whitespace-pre-wrap break-words"
                : "line-clamp-3 [overflow-wrap:anywhere]"
            }`}
          >
            {label}
          </p>
          {showExpand ? (
            <button
              type="button"
              className="mt-1 text-[11px] font-medium text-accent hover:underline"
              onClick={(event) => {
                event.stopPropagation();
                setExpanded(true);
              }}
            >
              Show all
            </button>
          ) : null}
        </div>
        <p className="text-[11px] text-content/40">{footerMeta}</p>
      </div>
      {notice.kind === "question" ? null : (
        <div className="flex gap-2 border-t border-stroke px-3.5 py-2.5">
          <button
            type="button"
            className="flex-1 rounded-md bg-content px-2.5 py-1 text-[11px] font-medium text-background-base hover:bg-content/80"
            onClick={() => onApproval(session.id, requestId, "allow")}
          >
            Allow
          </button>
          <button
            type="button"
            className="flex-1 rounded-md bg-content/10 px-2.5 py-1 text-[11px] font-medium text-content/70 hover:bg-content/20"
            onClick={() => onApproval(session.id, requestId, "deny")}
          >
            Deny
          </button>
        </div>
      )}
    </article>
  );
}

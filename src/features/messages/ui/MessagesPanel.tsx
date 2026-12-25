import { useClientCheck } from "../hooks/useClientCheck";
import { useMemo, useState, type ReactNode } from "react";
import { HARNESS_TITLE, type HarnessId } from "../../sessions/model/session";
import { projectKey, projectName } from "../../../shared/lib/paths";
import { useTabGroupLogos } from "../../projects/hooks/useTabGroupLogos";
import { ProjectIcon } from "../../projects/ui/CurrentProjectIcon";
import { useProjectAppearance } from "../../projects/hooks/useProjectAppearance";
import { looksLikeProject } from "../../projects/model/recents";
import { openSessionRef } from "../../sessions/model/sessionRefs";
import { HarnessIcon } from "../../sessions/ui/HarnessIcon";
import { resolveTabGroupLabel } from "../../workspace/model/tabGroups";
import { recordMessage } from "../model/messageLog";
import type { NamedEntry, NamedParty } from "../model/messageParties";
import { planSendToAll, sendToAll, type SendCandidate, type SendScope } from "../model/sendToAll";
import type { MessagesChipProps } from "./MessagesChip";

type SendProps = Pick<MessagesChipProps, "project" | "sendToAll"> & {
  isClient(path: string): boolean;
};
type MessagesPanelProps = SendProps & {
  entries: readonly NamedEntry[];
  onClose(): void;
};

const PAGE_SIZE = 100;
const kinds = { peer: "Message", app: "App send", handback: "Handback", all: "Send to all" };
const statuses = { delivered: "Delivered", sent: "Sent", failed: "Failed" };
const textButton = "rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent disabled:opacity-50";

/** `project / chat` with their icons, or just the chat when its project isn't known. The full name is in the tooltip. */
function Party({ project, harness, name }: {
  project?: { label: string; icon: ReactNode }; harness?: HarnessId; name: string;
})
{
  const title = (project ? `${project.label} / ${name}` : name) + (harness ? ` (${HARNESS_TITLE[harness]})` : "");
  return (
    <span className="flex min-w-0 items-center" title={title}>
      {project ? (
        <>
          {/* Chat titles are usually long: they give way first, so the project stays readable up to its cap. */}
          {project.icon}
          <span data-message-project className="max-w-[72px] shrink-0 truncate font-normal text-content/55">{project.label}</span>
          <span className="shrink-0 whitespace-pre font-normal text-content/55">{" / "}</span>
        </>
      ) : null}
      {harness ? (
        <span data-message-harness={harness} role="img" aria-label={HARNESS_TITLE[harness]} className="mr-1 shrink-0">
          <HarnessIcon harness={harness} className="size-3" />
        </span>
      ) : null}
      <span className="truncate">{name}</span>
    </span>
  );
}

export function MessagesPanel({ entries, onClose, ...sendProps }: MessagesPanelProps)
{
  const [limit, setLimit] = useState(PAGE_SIZE);
  const appearance = useProjectAppearance();
  const logos = useTabGroupLogos();
  const today = new Date().toDateString();
  // Renamed projects read the same here as in the sidebar. Monos live in the home folder, which isn't a project.
  const projectOf = ({ cwd }: NamedParty) =>
    cwd && looksLikeProject(cwd)
      ? { label: resolveTabGroupLabel(projectKey(cwd), appearance.groupLabels, projectName(cwd)),
        icon: <ProjectIcon cwd={cwd} appearance={appearance} logos={logos} className="mr-1 size-3.5" mascotClassName="size-2.5" /> }
      : undefined;

  return (
    <div data-messages-panel className="flex flex-col gap-3.5">
      <SendHeader {...sendProps} />
      {entries.length === 0 ? (
        <p className="text-content/55">No messages between sessions yet.</p>
      ) : (
        <div className="-mx-1.5 flex flex-col gap-1">
          {entries.slice(0, limit).map((row) => {
            const id = row.to.sessionId ?? row.from.sessionId;
            const date = new Date(row.at);
            return (
              <button
                key={row.id}
                type="button"
                data-message-row
                data-message-kind={row.kind}
                data-message-status={row.status}
                disabled={!id}
                onClick={() => {
                  if (id) {
                    openSessionRef(id);
                    onClose();
                  }
                }}
                className="rounded-md px-1.5 py-1 text-left enabled:hover:bg-content/5 focus-visible:outline-accent"
              >
                <span className="flex items-center gap-1.5 text-[11.5px] font-medium">
                  <Party
                    project={row.kind === "all" ? undefined : projectOf(row.from)}
                    harness={row.from.harness}
                    name={row.from.name ?? (row.kind === "all" ? "You" : "Outside session")}
                  />
                  <span className="text-content/55">→</span>
                  <Party project={projectOf(row.to)} harness={row.to.harness} name={row.to.name ?? "Outside session"} />
                  <time className="ml-auto shrink-0 text-[11px] font-normal tabular-nums text-content/55">
                    {date.toDateString() !== today ? date.toLocaleDateString(undefined, { day: "numeric", month: "short" }) + " " : null}
                    {date.toTimeString().slice(0, 5)}
                  </time>
                </span>
                <span className="mt-0.5 line-clamp-2 break-words leading-snug text-content/75">{row.text}</span>
                <span className="mt-0.5 flex gap-2 text-content/55">
                  {kinds[row.kind]}
                  <span className={row.status === "failed" ? "text-red-400" : undefined} title={row.error}>
                    {statuses[row.status]}
                  </span>
                </span>
              </button>
            );
          })}
        </div>
      )}
      {limit < entries.length ? (
        <button type="button" className={textButton} onClick={() => setLimit(limit + PAGE_SIZE)}>
          Show older
        </button>
      ) : null}
    </div>
  );
}

/**
 * A chat whose checkout is (or may still be) in a client folder is listed only
 * inside that same client project.
 */
function reachable(
  candidates: readonly SendCandidate[], project: string | undefined, isClient: (path: string) => boolean,
): SendCandidate[]
{
  const clientViewer = project !== undefined && isClient(project);
  return candidates.filter(({ cwd, checkout }) =>
    !checkout || !isClient(checkout) || (clientViewer && cwd === project));
}

function SendHeader({ project, sendToAll: adapter }: SendProps)
{
  const [expanded, setExpanded] = useState(false);
  const [scope, setScope] = useState<SendScope>("project");
  const [candidates, setCandidates] = useState(() => adapter.candidates());
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [summary, setSummary] = useState("");
  // Recipients are checked at their real location; until known, a folder is left out.
  const recipientPaths = useMemo(() => [project, ...candidates.flatMap((candidate) => [candidate.cwd, candidate.checkout])]
    .filter((path): path is string => !!path), [project, candidates]);
  const recipientCheck = useClientCheck(recipientPaths);
  const planClient = useMemo(() => recipientCheck ?? (() => true), [recipientCheck]);
  const plan = useMemo(() => planSendToAll(reachable(candidates, project, planClient), scope, project, planClient),
    [candidates, scope, project, planClient]);
  const count = plan.reach.length;
  // Built once per plan, so typing the message never redoes the list.
  const preview = useMemo(() => (
    <div className="break-words text-content/55">
      <p className="font-medium text-content/75">
        Gets it ({plan.reach.length}): {plan.reach.map((session) => session.title).join(", ")}
      </p>
      {plan.skipped.map(({ session, reason }) => (
        <p key={session.id} data-send-skipped>{session.title}: {reason}</p>
      ))}
    </div>
  ), [plan]);

  async function send()
  {
    const message = text.trim();
    if (!message || sending) {
      return;
    }
    const fresh = adapter.candidates();
    setCandidates(fresh);
    const current = planSendToAll(reachable(fresh, project, planClient), scope, project, planClient);
    if (!current.reach.length) {
      return;
    }
    // The project this batch started in, even if the window moves on mid-send.
    const origin = project;
    setSending(true);
    setSummary("");
    try {
      const results = await sendToAll(current, message, crypto.randomUUID(),
        (id, body, requestId) => adapter.submit(id, body, requestId, origin));
      let failed = 0;
      for (const [index, result] of results.entries()) {
        const session = current.reach[index];
        if (!result.ok) {
          failed++;
        }
        recordMessage({
          kind: "all",
          from: { name: "You", cwd: origin },
          to: { sessionId: result.id, name: session.title, cwd: session.cwd },
          status: result.ok ? "delivered" : "failed",
          text: message,
          error: result.error,
        });
      }
      setSummary(`Sent to ${results.length - failed}` + (failed ? `, ${failed} failed` : ""));
      setText("");
      setCandidates(adapter.candidates());
    } finally {
      setSending(false);
    }
  }

  return (
    <>
      <div className="flex items-center justify-between gap-2">
        <h2 className="text-[12px] font-medium tracking-[-0.01em] text-content">Messages</h2>
        <button
          type="button"
          className={textButton}
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded) {
              setCandidates(adapter.candidates());
            }
            setExpanded(!expanded);
          }}
        >
          Send to all
        </button>
      </div>
      {expanded ? (
        <div data-send-to-all className="flex flex-col gap-2">
          <div className="flex gap-1">
            {(["project", "all"] as const).map((value) => (
              <button
                key={value}
                type="button"
                className={`${textButton} aria-pressed:bg-selection aria-pressed:text-content`}
                aria-pressed={scope === value}
                disabled={sending}
                onClick={() => {
                  setScope(value);
                  setCandidates(adapter.candidates());
                  setSummary("");
                }}
              >
                {value === "project" ? "This project" : "All projects"}
              </button>
            ))}
          </div>
          <textarea
            aria-label="Message to send"
            rows={3}
            className="w-full resize-y rounded-md border border-content/10 bg-content/[0.03] px-2 py-1.5 text-[11.5px] focus-visible:outline-accent"
            value={text}
            disabled={sending}
            onChange={(event) => {
              setText(event.target.value);
              setSummary("");
            }}
          />
          {preview}
          <div className="flex items-center justify-between gap-2">
            <span role="status" className="text-content/55">{summary}</span>
            <button
              type="button"
              data-send-to-all-submit
              className={`${textButton} bg-content/5`}
              disabled={!count || !text.trim() || sending}
              onClick={send}
            >
              Send to {count} sessions
            </button>
          </div>
        </div>
      ) : null}
    </>
  );
}

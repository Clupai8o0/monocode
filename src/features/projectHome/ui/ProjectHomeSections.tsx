import { type ReactNode, useEffect, useState, useSyncExternalStore } from "react";
import { report } from "../../../platform/errors/report";
import { openPathWithDefaultApp } from "../../../platform/tauri/fs";
import { REMOTE_PATH_PREFIX } from "../../../shared/lib/remotePaths";
import { useProjectNeedsItems } from "../../needsYou/model/projectNeeds";
import { formatNeedsWaited } from "../../needsYou/ui/formatNeedsWaited";
import { NEEDS_LOOK } from "../../needsYou/ui/needsLook";
import { sessionDisplayTitle } from "../../sessions/model/session";
import { useHandoff } from "../model/handoff";
import {
  projectHomeActions,
  type ProjectHomeActions,
  subscribeProjectHomeSessions,
} from "../model/homeActions";
import { createPlanPrompt, SUGGEST_TASKS_PROMPT } from "../model/homePrompts";
import { useReadyItems } from "../model/readyList";
import { usePlan } from "../model/usePlan";
import { planPathLabel } from "./planPathLabel";
import { PlanSection } from "./PlanSection";
import { ReadyList } from "./ReadyList";

type Props = {
  project: string;
  variant: "inline" | "dialog";
  onAfterAction?: () => void;
  header?: ReactNode;
  /** Dialog hosts can supply their callbacks before App registers its actions. */
  fallbackActions?: Partial<ProjectHomeActions>;
};

const actionClass =
  "self-start rounded-md bg-content/8 px-2.5 py-1 text-[12px] font-medium text-content/80 transition-colors hover:bg-content/12 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent";
const rowClass =
  "w-full rounded-md text-left transition-colors hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent";

function Heading({ title, meta }: { title: string; meta?: ReactNode }) {
  return (
    <h3 className="mb-2.5 flex flex-wrap items-baseline gap-x-2 text-[13px] font-semibold text-content">
      {title}
      {meta != null ? (
        <>
          {" "}
          <small className="text-[11px] font-normal text-content/45 tabular-nums">
            {meta}
          </small>
        </>
      ) : null}
    </h3>
  );
}

function LatestHandoff({
  handoff,
}: {
  handoff: ReturnType<typeof useHandoff>;
}) {
  const ready = handoff.status === "ready";
  const [, setTick] = useState(0);
  // Keep "3 m ago" true while the empty chat sits open (UI timer only).
  useEffect(() => {
    if (!ready) return;
    const timer = window.setInterval(() => setTick((n) => n + 1), 60_000);
    return () => window.clearInterval(timer);
  }, [ready]);
  if (handoff.status !== "ready") return null;
  const { path, summary, mtimeMs } = handoff;
  const age = mtimeMs === null ? null : formatNeedsWaited(Date.now(), mtimeMs);
  const meta =
    age && age !== "now" ? `${age.slice(0, -1)} ${age.slice(-1)} ago` : age;
  const preview = (
    <>
      {summary.heading ? (
        <span className="text-content/85">{summary.heading}</span>
      ) : null}
      {summary.lines.map((line, index) => (
        <span key={index}>{line}</span>
      ))}
    </>
  );
  const previewClass = "flex flex-col gap-1 leading-relaxed text-content/60";
  return (
    <section data-home-section="handoff" className="mb-8 @[640px]:mb-0">
      <Heading title="Latest handoff" meta={meta} />
      {path.startsWith(REMOTE_PATH_PREFIX) ? (
        <div className={previewClass}>{preview}</div>
      ) : (
        <button
          type="button"
          title={path}
          onClick={() => {
            void openPathWithDefaultApp(path).catch((error) =>
              report(error, "projectHome.openHandoff"),
            );
          }}
          className={`${rowClass} ${previewClass}`}
        >
          {preview}
        </button>
      )}
    </section>
  );
}

export function ProjectHomeSections(props: Props) {
  return (
    <div
      data-project-home-sections={props.variant}
      className="@container font-sans text-[12.5px] text-content [overflow-wrap:anywhere]"
    >
      <HomeColumns key={props.project} {...props} />
    </div>
  );
}

function HomeColumns({
  project,
  variant,
  header,
  onAfterAction,
  fallbackActions,
}: Props) {
  // App can replace the registered handlers after a render.
  const currentActions = () => projectHomeActions() ?? fallbackActions;
  const actions = currentActions();
  const needs = useProjectNeedsItems(project);
  const readyItems = useReadyItems(project);
  const handoff = useHandoff(project);
  const plan = usePlan(project);

  // Re-render when a shown session's title changes (a rename), not on every
  // session list change.
  const readTitles = () =>
    needs
      .map(({ sessionId }) => {
        const session = currentActions()?.lookupSession?.(sessionId);
        return session ? sessionDisplayTitle(session.title, session.harness) : "";
      })
      .join("\u0000");
  useSyncExternalStore(subscribeProjectHomeSessions, readTitles, readTitles);

  const seen = new Set<string>();
  const rows = needs.flatMap(({ sessionId, kind }) => {
    if (seen.has(sessionId)) return [];
    seen.add(sessionId);
    const session = actions?.lookupSession?.(sessionId);
    if (!session) return [];
    const title = sessionDisplayTitle(session.title, session.harness);
    return [{ sessionId, title, ...NEEDS_LOOK[kind] }];
  });
  const openSession = (id: string) => {
    const open = currentActions()?.openSession;
    if (!open) return;
    open(id);
    onAfterAction?.();
  };
  const newChat = (prompt: string) => {
    const start = currentActions()?.newChat;
    if (!start) return;
    start(project, prompt);
    onAfterAction?.();
  };

  const dialog = variant === "dialog";
  // The header (the dialog's Mono offer) leads the Ready list, as before.
  const showReady = dialog || readyItems.length > 0 || Boolean(header);
  const readyCount = readyItems.filter((item) => !item.startedAt).length;
  const showLeft =
    header || rows.length > 0 || showReady || handoff.status === "ready";
  const scroll = dialog ? "@[640px]:max-h-[62vh] @[640px]:overflow-y-auto" : "";
  const planPath =
    plan.status === "ready" ? planPathLabel(plan.path, project) : undefined;

  return (
    <div className="gap-10 @[640px]:grid @[640px]:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] @[640px]:items-start">
      {showLeft ? (
        <div className={`min-w-0 ${scroll}`}>
          {rows.length > 0 ? (
            <section
              data-home-section="needs"
              className="mb-8 @[640px]:last:mb-0"
            >
              <Heading title="Needs you" meta={rows.length} />
              {rows.map(({ sessionId, title, label, Icon, className }) => (
                <button
                  key={sessionId}
                  type="button"
                  onClick={() => openSession(sessionId)}
                  className={`${rowClass} flex items-start gap-2 py-1.5`}
                >
                  <Icon
                    aria-hidden
                    className={`mt-0.5 size-3.5 shrink-0 ${className}`}
                  />
                  <span>
                    <span className="block font-medium">{title}</span>
                    <span className="text-[11.5px] text-content/55">
                      {label}
                    </span>
                  </span>
                </button>
              ))}
            </section>
          ) : null}

          {showReady ? (
            <section
              data-home-section="ready"
              data-project-home-ready
              className="mb-8 @[640px]:last:mb-0"
            >
              <Heading title="Ready to start" meta={readyCount} />
              <div className="flex flex-col gap-2.5">
                {header}
                {dialog && readyCount === 0 ? (
                  <>
                    <p className="leading-relaxed text-content/55">
                      Nothing waiting. Lead chats add work here, or an agent can
                      suggest what to do next.
                    </p>
                    {actions?.newChat ? (
                      <button
                        type="button"
                        onClick={() => newChat(SUGGEST_TASKS_PROMPT)}
                        className={actionClass}
                      >
                        Ask an agent to suggest tasks
                      </button>
                    ) : null}
                  </>
                ) : null}
                {readyItems.length > 0 ? (
                  <ReadyList
                    items={readyItems}
                    homeProject={project}
                    onOpenSession={
                      actions?.openSession ? openSession : undefined
                    }
                  />
                ) : null}
              </div>
            </section>
          ) : null}

          <LatestHandoff handoff={handoff} />
        </div>
      ) : null}

      <section
        data-home-section="roadmap"
        data-project-home-plan
        className={`min-w-0 only:col-span-full ${scroll}`}
      >
        <Heading
          title="Roadmap"
          meta={
            plan.status === "ready" && plan.plan ? (
              <span title={plan.path}>from {planPath}</span>
            ) : null
          }
        />
        <PlanSection
          state={plan}
          project={project}
          onCreatePlan={
            actions?.newChat
              ? () => newChat(createPlanPrompt(planPath))
              : undefined
          }
          actionClass={actionClass}
        />
      </section>
    </div>
  );
}

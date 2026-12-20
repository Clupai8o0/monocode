import { useState } from "react";
import { Modal } from "../../../shared/ui/Modal";
import { Check, ChevronRight, CircleDashed } from "../../../shared/ui/icons";
import { createPlanPrompt, SUGGEST_TASKS_PROMPT } from "../model/homePrompts";
import { PHASE_STATUS_LABEL } from "../model/planModel";
import { useReadyItems } from "../model/readyList";
import { usePlan } from "../model/usePlan";
import type { PhaseStatus, PlanPhase } from "../model/types";
import { planPathLabel } from "./planPathLabel";
import { ReadyList } from "./ReadyList";
import { MonoSuggestionChip } from "../../monos/suggest/MonoSuggestionChip";
import {
  useMonoSuggestion,
  type OpenSuggestedMono,
} from "../../monos/suggest/useMonoSuggestion";
import type { Session } from "../../sessions/model/session";

const STATUS_CHIP: Record<PhaseStatus, string> = {
  done: "bg-emerald-500/15 text-emerald-400",
  built: "bg-emerald-500/15 text-emerald-400",
  progress: "bg-accent/15 text-accent",
  blocked: "bg-red-500/15 text-red-400",
  todo: "bg-content/8 text-content/55",
};

type Props = {
  project: string;
  name: string;
  onClose: () => void;
  onOpenSession: (sessionId: string) => void;
  onOpenModels?: () => void;
  onOpenMono?: OpenSuggestedMono;
  liveSessions?: readonly Session[];
  /** Opens a new chat in this project with the prompt in its composer. */
  onNewChat?: (prompt: string) => void;
};

export function ProjectHomeDialog({
  project,
  name,
  onClose,
  onOpenSession,
  onOpenModels,
  onOpenMono,
  liveSessions,
  onNewChat,
}: Props) {
  const { chip } = useMonoSuggestion({
    place: "home",
    project,
    liveSessions,
    onOpenMono: onOpenMono && ((id, prompt) => {
      onClose();
      return onOpenMono(id, prompt);
    }),
  });
  const planState = usePlan(project);
  const readyItems = useReadyItems(project);
  const readyCount = readyItems.filter((item) => !item.startedAt).length;

  const actionClass =
    "self-start rounded-md bg-content/8 px-2.5 py-1 text-[12px] font-medium text-content/80 transition-colors hover:bg-content/12 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent";

  // Two columns from 640px: Ready to start (what you can act on now) on the
  // left, the plan beside it. Each column scrolls on its own, so a long plan
  // never pushes the Ready list out of reach. Narrower, they stack.
  return (
    <Modal title={name} description="Project home" size="lg" onClose={onClose}>
      <div
        data-project-home
        className="flex max-h-[70vh] flex-col gap-6 overflow-y-auto p-4 font-sans text-[12.5px] sm:grid sm:max-h-none sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] sm:items-start sm:gap-8 sm:overflow-visible"
      >
        <section
          data-project-home-ready
          className="flex flex-col sm:max-h-[70vh] sm:overflow-y-auto"
        >
          <h3 className="text-[13px] font-semibold text-content">
            Ready to start ({readyCount})
          </h3>
          <div className="mt-3 flex flex-col gap-2.5">
            {chip ? <MonoSuggestionChip {...chip} /> : null}
            {readyCount === 0 ? (
              <>
                <p className="leading-relaxed text-content/55">
                  Nothing waiting. Lead chats add work here, or an agent can
                  suggest what to do next.
                </p>
                {onNewChat ? (
                  <button
                    type="button"
                    onClick={() => onNewChat(SUGGEST_TASKS_PROMPT)}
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
                onOpenSession={(sessionId) => {
                  onOpenSession(sessionId);
                  onClose();
                }}
              />
            ) : null}
          </div>
          {onOpenModels ? (
            <div className="mt-5">
              <button
                type="button"
                onClick={onOpenModels}
                className="rounded px-1.5 py-0.5 text-[11.5px] font-medium text-content/65 transition-colors hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
              >
                Models for this project…
              </button>
            </div>
          ) : null}
        </section>

        <section
          data-project-home-plan
          className="flex flex-col sm:max-h-[70vh] sm:overflow-y-auto"
        >
          <h3 className="text-[13px] font-semibold text-content">Plan</h3>
          <div className="mt-3">
            <PlanSection
              state={planState}
              project={project}
              onCreatePlan={
                onNewChat
                  ? () =>
                      onNewChat(
                        createPlanPrompt(
                          planState.status === "ready"
                            ? planPathLabel(planState.path, project)
                            : undefined,
                        ),
                      )
                  : undefined
              }
              actionClass={actionClass}
            />
          </div>
        </section>
      </div>
    </Modal>
  );
}

function PlanSection({
  state,
  project,
  onCreatePlan,
  actionClass,
}: {
  state: ReturnType<typeof usePlan>;
  project: string;
  onCreatePlan?: () => void;
  actionClass: string;
}) {
  if (state.status === "loading") {
    return (
      <div className="flex flex-col gap-3" aria-busy>
        {Array.from({ length: 4 }, (_, index) => (
          <div
            key={index}
            className="h-14 animate-pulse rounded-lg bg-content/5"
          />
        ))}
      </div>
    );
  }
  if (state.status === "none" || state.plan === null) {
    const missing = state.status === "none";
    return (
      <div className="flex flex-col gap-2.5">
        <p className="leading-relaxed text-content/55">
          {missing ? (
            "No plan yet. Project home shows the roadmap table in docs/plan.md."
          ) : (
            <>
              <span title={state.path}>
                {planPathLabel(state.path, project)}
              </span>{" "}
              has no roadmap table yet.
            </>
          )}
        </p>
        {onCreatePlan ? (
          <button type="button" onClick={onCreatePlan} className={actionClass}>
            {missing ? "Create a plan" : "Add a roadmap table"}
          </button>
        ) : null}
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[11px] text-content/45" title={state.path}>
        {planPathLabel(state.path, project)}
      </p>
      {state.plan.phases.map((phase) => (
        <PlanPhaseRow key={phase.id} phase={phase} />
      ))}
    </div>
  );
}

function PlanPhaseRow({ phase }: { phase: PlanPhase }) {
  const [expanded, setExpanded] = useState(false);
  const finished = phase.status === "done" || phase.status === "built";
  const collapsed = finished && !expanded;
  const toggle = () => setExpanded((value) => !value);
  const heading = (
    <>
      <span
        className={`font-semibold text-content ${collapsed ? "truncate" : ""}`}
      >
        {phase.name}
      </span>
      <span
        className={`shrink-0 rounded px-1.5 py-0.5 text-[11px] font-medium ${STATUS_CHIP[phase.status]}`}
      >
        {PHASE_STATUS_LABEL[phase.status]}
      </span>
      {phase.statusNote && !collapsed ? (
        <span className="text-[11.5px] text-content/50">
          {phase.statusNote}
        </span>
      ) : null}
    </>
  );

  return (
    <article data-plan-phase={phase.id} className="flex flex-col gap-1.5">
      {finished ? (
        <button
          type="button"
          onClick={toggle}
          aria-expanded={expanded}
          className={`flex items-center gap-x-2 gap-y-1 rounded text-left hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${expanded ? "flex-wrap" : ""}`}
        >
          <ChevronRight
            className={`size-3.5 shrink-0 text-content/55 ${expanded ? "rotate-90" : ""}`}
            aria-hidden
          />
          {heading}
        </button>
      ) : (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1">
          {heading}
        </div>
      )}
      {finished && expanded && phase.what ? (
        <p className="text-[12px] leading-relaxed text-content/75">
          {phase.what}
        </p>
      ) : null}
      {!finished && phase.what ? (
        <button
          type="button"
          onClick={toggle}
          className={`text-left text-[12px] leading-relaxed text-content/75 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
            expanded ? "" : "line-clamp-2"
          }`}
        >
          {phase.what}
        </button>
      ) : null}
      {!collapsed && phase.checks.length > 0 ? (
        <ul className="mt-0.5 flex flex-col gap-1 pl-0.5">
          {phase.checks.map((check, index) => (
            <li
              key={`${phase.id}-${index}`}
              className="flex items-start gap-2 text-[12px] text-content/70"
            >
              {check.met ? (
                <Check
                  className="mt-0.5 size-3.5 shrink-0 text-emerald-400"
                  strokeWidth={2}
                  aria-hidden
                />
              ) : (
                <CircleDashed
                  className="mt-0.5 size-3.5 shrink-0 text-content/40"
                  strokeWidth={1.75}
                  aria-hidden
                />
              )}
              <span className={check.met ? "text-content/50" : undefined}>
                {check.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

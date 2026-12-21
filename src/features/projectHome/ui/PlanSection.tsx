import { useState } from "react";
import { Check, ChevronRight, CircleDashed } from "../../../shared/ui/icons";
import { PHASE_STATUS_LABEL } from "../model/planModel";
import { splitPhases } from "../model/roadmapView";
import type { PhaseStatus, PlanPhase } from "../model/types";
import type { PlanState } from "../model/usePlan";
import { planPathLabel } from "./planPathLabel";

export const STATUS_CHIP: Record<PhaseStatus, string> = {
  done: "bg-emerald-500/15 text-emerald-400",
  built: "bg-emerald-500/15 text-emerald-400",
  progress: "bg-accent/15 text-accent",
  blocked: "bg-red-500/15 text-red-400",
  todo: "bg-content/8 text-content/55",
};

const rowClass =
  "flex w-full items-center gap-2 rounded-md py-1.5 text-left transition-colors hover:bg-content/5 focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-accent";

export function PlanSection({
  state,
  project,
  onCreatePlan,
  actionClass,
}: {
  state: PlanState;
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
  const { active, next, done } = splitPhases(state.plan.phases);
  return (
    <>
      {active.map((phase) => (
        <PlanPhaseRow key={phase.id} phase={phase} />
      ))}
      {next.map((phase) => (
        <PlanPhaseRow key={phase.id} phase={phase} />
      ))}
      {done.length > 0 ? <DonePhases phases={done} /> : null}
    </>
  );
}

function DonePhases({ phases }: { phases: PlanPhase[] }) {
  const [open, setOpen] = useState(false);
  return (
    <div className="mt-2">
      <button
        type="button"
        data-plan-done-toggle
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className={`${rowClass} text-content/60 hover:text-content`}
      >
        <ChevronRight
          className={`size-3.5 ${open ? "rotate-90" : ""}`}
          aria-hidden
        />
        Done ({phases.length})
      </button>
      {/* Keep individual expansions across folds, out of the tab order when closed. */}
      <div
        inert={!open}
        className={`grid motion-safe:transition-[grid-template-rows] ${open ? "grid-rows-[1fr]" : "grid-rows-[0fr]"}`}
      >
        <div className="min-h-0 overflow-hidden">
          {phases.map((phase) => (
            <PlanPhaseRow
              key={phase.id}
              phase={phase}
              onExpand={() => setOpen(true)}
            />
          ))}
        </div>
      </div>
    </div>
  );
}

export function PlanPhaseRow({
  phase,
  onExpand,
}: {
  phase: PlanPhase;
  onExpand?: () => void;
}) {
  const active = phase.status === "progress" || phase.status === "blocked";
  const [expanded, setExpanded] = useState(false);
  const open = active || expanded;
  const heading = (
    <>
      <span
        className={`shrink-0 rounded-full px-2 py-0.5 text-[11px] font-medium ${STATUS_CHIP[phase.status]}`}
      >
        {phase.status === "todo" ? "Up next" : PHASE_STATUS_LABEL[phase.status]}
      </span>
      <span className={`font-medium text-content ${open ? "" : "truncate"}`}>
        {phase.name}
      </span>
      {open && phase.statusNote ? (
        <span className="text-[11.5px] text-content/50">
          {phase.statusNote}
        </span>
      ) : null}
    </>
  );

  return (
    <article data-plan-phase={phase.id} className={open ? "mb-3.5" : undefined}>
      {active ? (
        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 py-1.5">
          {heading}
        </div>
      ) : (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            if (!expanded) onExpand?.();
            setExpanded(!expanded);
          }}
          className={`${rowClass} ${expanded ? "flex-wrap" : ""}`}
        >
          {heading}
          <ChevronRight
            className={`ml-auto size-3.5 shrink-0 text-content/45 ${expanded ? "rotate-90" : ""}`}
            aria-hidden
          />
        </button>
      )}
      {open && phase.what ? (
        <p className="mb-1.5 leading-relaxed text-content/75">{phase.what}</p>
      ) : null}
      {open && phase.checks.length > 0 ? (
        <ul className="flex flex-col gap-1 pl-0.5">
          {phase.checks.map((check, index) => (
            <li key={index} className="flex items-start gap-2 text-content/60">
              {check.met ? (
                <Check
                  className="mt-0.5 size-3.5 shrink-0 text-emerald-400"
                  aria-hidden
                />
              ) : (
                <CircleDashed
                  className="mt-0.5 size-3.5 shrink-0 text-content/40"
                  aria-hidden
                />
              )}
              <span className="sr-only">{check.met ? "Met" : "Pending"}</span>
              <span className={check.met ? "text-content/85" : undefined}>
                {check.text}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

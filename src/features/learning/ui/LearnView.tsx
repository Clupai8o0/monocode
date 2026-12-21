import { useMemo, useState, type ReactNode } from "react";
import { OverlayNav } from "../../../app/shell/TitleBar";
import { WindowControls } from "../../../app/shell/WindowControls";
import { IS_MAC } from "../../../platform/tauri/platform";
import { Check, Gamepad, GraduationCap } from "../../../shared/ui/icons";
import { saveLearnSettings } from "../model/learnSettings";
import { packPath, packPercent } from "../model/plan";
import type { DerivedProgress, NotionCache, ReviewItem } from "../model/types";
import { thisWeekSteps, useNotionCache } from "../notion/sync";
import { CompanionPeek } from "./buddy/Buddy";
import { useChooseCoursesFolder, useLearnPlan } from "./index";
import { LearnRoom } from "./LearnRoom";
import { patternDeck } from "./patternRush";
import { ReviewSession } from "./ReviewSession";
import { RushGame } from "./RushGame";
import { LearnLinks, StepPanel } from "./StepPanel";
import { matchesDatabase, timeAgo } from "./syncStatus";
import "./learn.css";

export type LearnViewProps = {
  tabbed?: boolean;
  active?: boolean;
  besideRail?: boolean;
  compactRail?: boolean;
  onClose: () => void;
  onToggleSidebar?: () => void;
};

function LearnShell({
  tabbed, besideRail, compactRail, onClose, onToggleSidebar, children,
}: LearnViewProps & { children: ReactNode })
{
  return (
    <div role="region" aria-label="Learn" className="flex min-h-0 min-w-0 flex-1 flex-col text-content">
      {!tabbed && (
        <div
          data-app-view-header
          className="flex h-10 shrink-0 select-none items-center border-b border-stroke"
          data-tauri-drag-region="deep"
        >
          {IS_MAC && compactRail && <div className="w-4 shrink-0" />}
          {IS_MAC && !besideRail && <div className="w-[78px] shrink-0" />}
          {!besideRail && <OverlayNav onBack={onClose} onToggleSidebar={onToggleSidebar} />}
          <div className="flex min-w-0 flex-1 items-center gap-2 px-3 text-[13px]">
            <GraduationCap className="size-3.5 shrink-0 text-content/45" />
            <span className="min-w-0 truncate">Learn</span>
          </div>
          {!IS_MAC && <WindowControls />}
        </div>
      )}
      {children}
    </div>
  );
}

type Selection = { pack: string; unit: string; step?: string };

function ThisWeek({ cache, steps, progress, select }: {
  cache: NotionCache;
  steps: ReturnType<typeof thisWeekSteps>;
  progress: DerivedProgress;
  select: (selection: Selection) => void;
})
{
  return (
    <section aria-label="This week">
      <h3 className="px-4 font-semibold">This week</h3>
      <p className="mt-1 mb-2 px-4 text-xs break-words text-content/55">
        {cache.error || (cache.readAt ? `From Notion · ${timeAgo(cache.readAt)}` : "From Notion")}
      </p>
      {steps.map(({ pack, unit, step, row }) => {
        const done = progress.stepsDone.has(row.key);
        const last = progress.exerciseLast?.get(row.key);
        const mark = last ? (last === "passed" ? "Passed" : "Failed") : row.exercise;
        return (
          <button
            key={row.pageId}
            className="learn-week-step flex w-full items-center gap-3.5 rounded-lg px-4 py-2 text-left hover:bg-selection"
            data-status={done ? "done" : undefined}
            onClick={() => select({ pack: pack.pack.slug, unit: unit.id, step: step.id })}
          >
            <span className="grid w-10 shrink-0 place-items-center">
              <span className="learn-ring">{done && <Check aria-label="Done" className="size-3.5" />}</span>
            </span>
            <span className="min-w-0 flex-1 break-words">
              {step.title}
              <span className="block text-xs text-content/55">{pack.pack.title}</span>
            </span>
            {mark && (
              <span className={`text-xs ${mark === "Passed" ? "text-diff-add-fg" : "text-diff-del-fg"}`}>{mark}</span>
            )}
          </button>
        );
      })}
    </section>
  );
}

export function LearnView(props: LearnViewProps)
{
  const data = useLearnPlan();
  return (
    <LearnShell {...props}>
      <LearnContent key={data.snapshot.folder} {...data} active={props.active} />
    </LearnShell>
  );
}

function LearnContent({ snapshot, settings, progress, plan, active }:
  ReturnType<typeof useLearnPlan> & { active?: boolean })
{
  const { packs, problems, status } = snapshot;
  const cache = useNotionCache();
  // The shell re-renders during streaming. Recheck the week on the progress clock.
  const minute = Math.floor(Date.now() / 60_000);
  const week = useMemo(
    () => matchesDatabase(cache, settings.notionDatabase) ? thisWeekSteps(cache.rows, packs, Date.now()) : [],
    [cache, settings.notionDatabase, packs, minute],
  );
  const { choose, error } = useChooseCoursesFolder();
  const [selected, setSelected] = useState<Selection>();
  const [review, setReview] = useState<ReviewItem[]>();
  const [rush, setRush] = useState(false);
  const deck = useMemo(() => patternDeck(packs), [packs]);
  const playable = deck.size >= 2;
  const current = packs.find(({ pack }) => pack.slug === settings.currentPack) ?? packs[0];
  const panel = packs.find(({ pack }) => pack.slug === selected?.pack);
  const unit = panel?.pack.units.find((item) => item.id === selected?.unit);
  const refreshing = status === "cached" || status === "loading";
  const { next } = plan;
  const count = plan.review.length;
  const minutes = Math.ceil(count / 2);
  const cards = count === 1 ? "1 card" : `${count} cards`;
  const estimate = minutes === 1 ? "1 minute" : `${minutes} minutes`;

  if (review) {
    return <ReviewSession items={review} cards={progress.cards} active={active} onClose={() => setReview(undefined)} />;
  }
  if (rush) {
    return (
      <div className="flex min-h-0 flex-1 flex-col">
        <div className="flex items-center px-4 pt-3">
          <button type="button" className="learn-secondary" onClick={() => setRush(false)}>Back to Learn</button>
        </div>
        <RushGame snapshot={snapshot} rushBest={progress.rushBest} active={active} />
      </div>
    );
  }

  return (
    <div className="learn-stage relative flex min-h-0 flex-1 overflow-hidden">
      <div className="relative flex min-w-0 flex-1 overflow-hidden">
        {settings.room && <LearnRoom />}
        <div className="relative flex-1 overflow-auto overscroll-contain">
          <div className="learn-column flex max-w-[600px] flex-col gap-7 text-sm">
            <header className="flex flex-wrap items-start justify-between gap-2 px-4">
              <div className="min-w-0">
                <h2 className="text-xl font-semibold tracking-tight">Learn</h2>
                {current && (
                  <p className="mt-1 text-[12.5px] break-words text-content/55">
                    {current.pack.title} · {packPercent(current, progress)}% done
                  </p>
                )}
                {refreshing && <span role="status" className="text-xs text-content/55">Refreshing</span>}
              </div>
              {current && (
                <div className="pt-1 text-xs whitespace-nowrap text-content/65 tabular-nums">
                  {progress.xp} XP · {progress.streak} day streak
                </div>
              )}
              {current && <LearnLinks key={current.pack.slug} links={current.pack.links} collapse />}
            </header>
            {packs.length > 1 && (
              <div className="flex flex-wrap gap-1.5 px-4">
                {packs.map(({ pack }) => (
                  <button
                    type="button"
                    key={pack.slug}
                    aria-pressed={pack.slug === current.pack.slug}
                    className="max-w-full truncate rounded-full bg-selection-subtle px-3 py-1 text-xs hover:bg-selection aria-pressed:bg-accent/15 aria-pressed:text-accent"
                    onClick={() => {
                      setSelected(undefined);
                      saveLearnSettings({ currentPack: pack.slug });
                    }}
                  >
                    {pack.title}
                  </button>
                ))}
              </div>
            )}
            {!current ? (
              <div className="space-y-3 px-4 break-words">
                {!settings.folder ? (
                  <p>Choose a folder with your courses to start learning.</p>
                ) : !refreshing && (
                  <p>No courses in {settings.folder}</p>
                )}
                {snapshot.error && <p role="alert">{snapshot.error}</p>}
                {problems.map(({ file, message }) => (
                  <p className="text-xs text-content/65" key={file}>{file} · {message}</p>
                ))}
                {error && <p role="alert">{error}</p>}
                {!refreshing && <button className="learn-primary" onClick={choose}>Choose folder</button>}
              </div>
            ) : (
              <>
                {week.length > 0 && (
                  <ThisWeek cache={cache} steps={week} progress={progress} select={setSelected} />
                )}
                <div className="space-y-2">
                  <div className="learn-task">
                    <span className="learn-icon">{count || <Check className="size-5" />}</span>
                    <div className="min-w-0 flex-1">
                      <h3 className="font-semibold">{count ? `Review ${cards}` : "No cards due"}</h3>
                      {count > 0 && <p className="text-[12.5px] text-content/55">About {minutes} min</p>}
                    </div>
                    {count > 0 && (
                      <button className="learn-primary" onClick={() => setReview(plan.review)}>Start review</button>
                    )}
                  </div>
                  {!week.length && next && (
                    <div className="learn-task">
                      <span className="learn-icon"><GraduationCap className="size-5 text-accent" /></span>
                      <div className="min-w-0 flex-1 break-words">
                        <h3 className="font-semibold">Today: {next.step.title}</h3>
                        {next.step.minutes != null && <p className="text-[12.5px] text-content/55">{next.step.minutes} min</p>}
                      </div>
                      <button
                        className="learn-secondary"
                        onClick={() => setSelected({
                          pack: next.pack.pack.slug, unit: next.unit.id, step: next.step.id,
                        })}
                      >
                        Open
                      </button>
                    </div>
                  )}
                  <div className="learn-task" role="group" aria-label="Pattern Rush">
                    <span className="learn-icon"><Gamepad className="size-5 text-accent" /></span>
                    <div className="min-w-0 flex-1 break-words">
                      <h3 className="font-semibold">Pattern Rush</h3>
                      <p className="text-[12.5px] text-content/55">
                        {playable
                          ? `60 seconds · Best ${progress.rushBest.toLocaleString()}`
                          : "A 60-second quiz: send each problem to the pattern that solves it. Needs a course with 'Which pattern?' cards."}
                      </p>
                      {!playable && error && <p role="alert">{error}</p>}
                    </div>
                    {playable ? (
                      <button type="button" className="learn-primary" onClick={() => setRush(true)}>Play</button>
                    ) : (
                      <button type="button" className="learn-secondary" onClick={choose}>Choose courses folder</button>
                    )}
                  </div>
                </div>
                <section>
                  <h3 className="mb-2.5 px-4 text-xs text-content/55">Your path</h3>
                  {packPath(current, progress).map(({ unit, status, done, total }) => (
                    <button
                      key={unit.id}
                      className="learn-unit flex min-h-10 w-full items-center gap-3.5 rounded-lg px-4 py-1 text-left hover:bg-selection"
                      data-status={status}
                      aria-current={status === "now" ? "step" : undefined}
                      onClick={() => setSelected({
                        pack: current.pack.slug,
                        unit: unit.id,
                        step: unit.steps.find((item) => !progress.stepsDone.has(`${current.pack.slug}/${item.id}`))?.id,
                      })}
                    >
                      <span className="grid w-10 shrink-0 place-items-center">
                        <span className="learn-ring">{status === "done" && <Check className="size-3.5" />}</span>
                      </span>
                      <span className="min-w-0 flex-1 break-words">{unit.title}</span>
                      <span className="text-[12.5px] font-normal whitespace-nowrap text-content/55">{done} of {total}</span>
                    </button>
                  ))}
                </section>
              </>
            )}
          </div>
        </div>
        {current && (
          <CompanionPeek
            key={count}
            side="right"
            size={92}
            lines={[count ? `${cards} today. about ${estimate} ._.` : "all caught up ._."]}
          />
        )}
      </div>
      {panel && unit && (
        <StepPanel
          key={panel.dir}
          pack={panel}
          unit={unit}
          selected={selected?.step}
          onSelect={(step) => setSelected({ pack: panel.pack.slug, unit: unit.id, step })}
          done={progress.stepsDone}
          exercisesPassed={progress.exercisesPassed}
          onClose={() => setSelected(undefined)}
        />
      )}
    </div>
  );
}

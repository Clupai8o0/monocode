import { useEffect, useRef, useState } from "react";
import { X } from "../../../shared/ui/icons";
import type { DerivedProgress, ReviewItem } from "../model/types";
import { useLearnPlan } from "./index";
import { ReviewSession } from "./ReviewSession";
import { RushGame } from "./RushGame";
import "./learn.css";

type Props = {
  busy: boolean;
  belowMenu?: boolean;
  onClose: () => void;
};

const tabs = ["Rush", "Cards"] as const;

export function PlayDock({ busy, belowMenu, onClose }: Props)
{
  const { snapshot, plan, progress } = useLearnPlan();
  const [tab, setTab] = useState<typeof tabs[number]>("Rush");
  const [sawBusy, setSawBusy] = useState(busy);
  const tabList = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (busy) {
      setSawBusy(true);
    }
  }, [busy]);

  useEffect(() => {
    function escape(event: KeyboardEvent)
    {
      if (event.key !== "Escape" || event.defaultPrevented || event.isComposing ||
        (event.target instanceof Element && event.target.closest('[role="dialog"], [role="menu"]'))) {
        return;
      }
      // The workspace uses unclaimed Escape presses to stop a running agent.
      event.preventDefault();
      onClose();
    }
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [onClose]);

  return (
    <aside aria-label="Play" className={`play-dock fixed right-0 bottom-0 z-30 flex w-[360px] max-w-full flex-col bg-background-base text-content shadow-xl ${belowMenu ? "top-17" : "top-10"}`}>
      <header className="flex items-center gap-3 px-4 pt-4">
        <div role="tablist" aria-label="Play" ref={tabList} className="flex flex-1 rounded-lg bg-selection-subtle p-1">
          {tabs.map((name, index) => (
            <button key={name} role="tab" id={`play-${name}`} aria-controls={`play-panel-${name}`}
              autoFocus={index === 0} aria-selected={tab === name} tabIndex={tab === name ? 0 : -1}
              className="h-8 flex-1 rounded-md text-[13px] font-medium text-content/60 hover:text-content aria-selected:bg-selection-strong aria-selected:text-content"
              onClick={() => setTab(name)}
              onKeyDown={event => {
                if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
                  event.preventDefault();
                  setTab(tabs[1 - index]);
                  tabList.current?.querySelectorAll("button")[1 - index].focus();
                }
              }}>
              {name}
            </button>
          ))}
        </div>
        <button aria-label="Close play panel" title="Close play panel (Esc)"
          className="grid size-8 place-items-center rounded-md text-content/60 hover:bg-selection hover:text-content"
          onClick={onClose}>
          <X className="size-4" />
        </button>
      </header>
      {sawBusy && !busy && <p role="status" className="px-4 pt-3 text-xs text-content/60">Your agents are done</p>}
      <div role="tabpanel" id="play-panel-Rush" aria-labelledby="play-Rush"
        className={tab === "Rush" ? "flex min-h-0 flex-1" : "hidden"}>
        <RushGame snapshot={snapshot} rushBest={progress.rushBest} active={tab === "Rush"} compact />
      </div>
      <div role="tabpanel" id="play-panel-Cards" aria-labelledby="play-Cards"
        className={tab === "Cards" ? "flex min-h-0 flex-1" : "hidden"}>
        <CardQueue key={snapshot.folder} items={plan.review} cards={progress.cards} onClose={onClose}
          active={tab === "Cards"} loading={snapshot.status === "loading"} />
      </div>
    </aside>
  );
}

function CardQueue({ items, cards, active, loading, onClose }: {
  items: ReviewItem[];
  cards: DerivedProgress["cards"];
  active: boolean;
  loading: boolean;
  onClose: () => void;
})
{
  // Freeze a queue during grading. A new session needs a fresh cursor and XP.
  const [queue, setQueue] = useState<{ items: ReviewItem[]; id: number }>();
  const [finished, setFinished] = useState(false);
  if (active && items.length && (!queue || (finished && items !== queue.items))) {
    setQueue({ items, id: (queue?.id ?? 0) + 1 });
    setFinished(false);
  }
  if (!queue) {
    return active && <p className="m-auto p-4 text-sm text-content/60">{loading ? "Refreshing" : "No cards due"}</p>;
  }
  return <ReviewSession key={queue.id} compact active={active} items={queue.items} cards={cards}
    onFinish={finished ? undefined : () => setFinished(true)} onClose={onClose} />;
}

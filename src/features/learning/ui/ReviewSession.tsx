import { useEffect, useState } from "react";
import { X } from "../../../shared/ui/icons";
import { useLearnSettings } from "../model/learnSettings";
import { recordCard } from "../model/progress";
import { isDue } from "../model/schedule";
import { CARD_KIND_LABELS, type CardResult, type DerivedProgress, type ReviewItem } from "../model/types";
import { Buddy } from "./buddy/Buddy";
import { resolveHemisphere, seasonalHat } from "./buddy/seasons";
import { ignoreStudyShortcut } from "./index";

export function ReviewSession({ items, cards, active = true, compact = false, onFinish, onClose }: {
  items: readonly ReviewItem[];
  cards?: DerivedProgress["cards"];
  active?: boolean;
  compact?: boolean;
  onFinish?: () => void;
  onClose: () => void;
})
{
  const settings = useLearnSettings();
  const [cursor, setCursor] = useState(0);
  const [shown, setShown] = useState<ReviewItem>();
  const [xp, setXp] = useState(0);
  // The dock or phone can grade a card while this queue is paused.
  let index = cursor;
  while (cards && index < items.length) {
    const { pack, card } = items[index];
    const state = cards.get(`${pack}/${card.id}`);
    if (!state || isDue(state, Date.now())) {
      break;
    }
    index++;
  }
  const item = items[index];
  const revealed = !!item && shown === item;

  useEffect(() => {
    if (!item) {
      onFinish?.();
    }
  }, [item, onFinish]);

  function answer(result: CardResult)
  {
    if (!revealed || !item) {
      return;
    }
    recordCard(item.pack, item.card.id, result);
    if (result === "had") {
      setXp(xp + 1);
    }
    setCursor(index + 1);
    setShown(undefined);
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    function keydown(event: KeyboardEvent)
    {
      if (ignoreStudyShortcut(event, compact)) {
        return;
      }
      if (!compact && event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (item && !revealed && event.key === " ") {
        event.preventDefault();
        setShown(item);
      } else if (revealed && (event.key === "1" || event.key === "2")) {
        event.preventDefault();
        answer(event.key === "1" ? "missed" : "had");
      }
    }
    window.addEventListener("keydown", keydown);
    return () => window.removeEventListener("keydown", keydown);
  });

  const buddy = settings.companion && (
    <Buddy
      look={settings.companionStyle}
      hat={settings.seasonal ? seasonalHat(new Date(), resolveHemisphere(settings.hemisphere)) : null}
      mood={item && !revealed ? "think" : "happy"}
      size={compact ? 56 : 84}
    />
  );
  return (
    <div className={`flex flex-1 overflow-auto overscroll-contain ${compact ? "p-4" : "p-6"}`}>
      <div className={`min-w-0 w-full max-w-[500px] text-sm ${compact ? "" : "m-auto"}`}>
        {item ? (
          <>
            <header className={`flex items-center justify-between gap-3 text-content/60 ${compact ? "mb-3 text-xs" : "mb-5"}`}>
              {compact ? <h2 className="text-sm font-semibold text-content">Review</h2> : (
                <button aria-label="Close review" title="Close review (Esc)" className="rounded-md p-1 hover:bg-selection" onClick={onClose}>
                  <X className="size-4" />
                </button>
              )}
              {index + 1} of {items.length}
            </header>
            <div key={index} className={`rounded-2xl bg-selection-subtle break-words ${compact ? "space-y-4 p-4" : "space-y-5 p-6"}`}>
              <span className="inline-block rounded-full bg-accent/15 px-2.5 py-1 text-xs font-medium text-accent">
                {CARD_KIND_LABELS[item.card.kind]}
              </span>
              <h2 className={`font-semibold whitespace-pre-wrap ${compact ? "text-base" : "text-xl"}`}>{item.card.prompt}</h2>
              {item.card.example && (
                <pre className="rounded-lg bg-background-base p-3 font-mono text-[13px] whitespace-pre-wrap">{item.card.example}</pre>
              )}
              <div className="flex justify-center">{buddy}</div>
              {revealed ? (
                <>
                  <div aria-live="polite" className="space-y-2 whitespace-pre-wrap">
                    <strong className="block text-base leading-relaxed font-medium">{item.card.answer}</strong>
                    {item.card.why && <p className="text-content/70">{item.card.why}</p>}
                  </div>
                  <div className="grid grid-cols-2 gap-3">
                    <button className="learn-secondary" aria-keyshortcuts="1" onClick={() => answer("missed")}>Missed</button>
                    <button className="learn-primary" aria-keyshortcuts="2" onClick={() => answer("had")}>Got it</button>
                  </div>
                  <p className="text-center text-xs text-content/55">Missed cards come back tomorrow</p>
                </>
              ) : (
                <>
                  <p className="text-center text-content/60">Answer in your head first.</p>
                  <button className="learn-primary w-full" aria-keyshortcuts="Space" onClick={() => setShown(item)}>Reveal</button>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-5">
            <h2 className="text-2xl font-semibold">+{xp} XP</h2>
            {buddy}
            <button className="learn-primary" onClick={onClose}>{compact ? "Done" : "Back to Learn"}</button>
          </div>
        )}
      </div>
    </div>
  );
}

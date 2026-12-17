import { useEffect, useState } from "react";
import { X } from "../../../shared/ui/icons";
import { useLearnSettings } from "../model/learnSettings";
import { recordCard } from "../model/progress";
import { CARD_KIND_LABELS, type CardResult, type ReviewItem } from "../model/types";
import { Buddy } from "./buddy/Buddy";
import { resolveHemisphere, seasonalHat } from "./buddy/seasons";
import { ignoreStudyShortcut } from "./index";

export function ReviewSession({ items, active = true, onClose }: {
  items: readonly ReviewItem[];
  active?: boolean;
  onClose: () => void;
})
{
  const settings = useLearnSettings();
  const [index, setIndex] = useState(0);
  const [revealed, setRevealed] = useState(false);
  const [xp, setXp] = useState(0);
  const item = items[index];

  function answer(result: CardResult)
  {
    if (!revealed || !item) {
      return;
    }
    recordCard(item.pack, item.card.id, result);
    if (result === "had") {
      setXp(xp + 1);
    }
    setIndex(index + 1);
    setRevealed(false);
  }

  useEffect(() => {
    if (!active) {
      return;
    }
    function keydown(event: KeyboardEvent)
    {
      if (ignoreStudyShortcut(event)) {
        return;
      }
      if (event.key === "Escape") {
        event.preventDefault();
        onClose();
      } else if (item && !revealed && event.key === " ") {
        event.preventDefault();
        setRevealed(true);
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
      size={84}
    />
  );
  return (
    <div className="flex flex-1 overflow-auto overscroll-contain p-6">
      <div className="m-auto w-full max-w-[500px] text-sm">
        {item ? (
          <>
            <header className="mb-5 flex items-center justify-between gap-3 text-content/60">
              <button aria-label="Close review" title="Close review (Esc)" className="rounded-md p-1 hover:bg-selection" onClick={onClose}>
                <X className="size-4" />
              </button>
              {index + 1} of {items.length}
            </header>
            <div key={index} className="space-y-5 rounded-2xl bg-selection-subtle p-6 break-words">
              <span className="inline-block rounded-full bg-accent/15 px-2.5 py-1 text-xs font-medium text-accent">
                {CARD_KIND_LABELS[item.card.kind]}
              </span>
              <h2 className="text-xl font-semibold whitespace-pre-wrap">{item.card.prompt}</h2>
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
                  <button className="learn-primary w-full" aria-keyshortcuts="Space" onClick={() => setRevealed(true)}>Reveal</button>
                </>
              )}
            </div>
          </>
        ) : (
          <div className="flex flex-col items-center gap-5">
            <h2 className="text-2xl font-semibold">+{xp} XP</h2>
            {buddy}
            <button className="learn-primary" onClick={onClose}>Back to Learn</button>
          </div>
        )}
      </div>
    </div>
  );
}

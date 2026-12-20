import { X } from "../../../shared/ui/icons";
import { PixelMascot } from "../../projects/ui/PixelMascot";
import type { MonoSuggestion } from "./monoSuggestions";

type Props = {
  suggestion: MonoSuggestion;
  ask: () => void;
  dismiss: () => void;
};

const button =
  "shrink-0 rounded-md hover:bg-content/8 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent";

export function MonoSuggestionChip({ suggestion, ask, dismiss }: Props) {
  return (
    <div
      role="status"
      data-mono-suggestion={suggestion.kind}
      className="flex min-w-0 items-center gap-2 rounded-lg border border-content/10 bg-content/[0.03] px-3 py-2 font-sans text-[12.5px] text-content/70"
    >
      <PixelMascot
        name={suggestion.mascot}
        color={suggestion.color}
        still
        className="size-[18px] shrink-0"
      />
      <span className="min-w-0 flex-1 text-left [overflow-wrap:anywhere]">
        {suggestion.text}
      </span>
      <button
        type="button"
        className={`${button} max-w-[45%] truncate px-1.5 py-1 font-medium text-content/90`}
        onClick={ask}
        title={suggestion.action}
      >
        {suggestion.action}
      </button>
      <button
        type="button"
        className={`${button} grid size-6 place-items-center text-content/50`}
        aria-label="Hide this suggestion"
        onClick={dismiss}
      >
        <X aria-hidden className="size-3.5" strokeWidth={1.75} />
      </button>
    </div>
  );
}

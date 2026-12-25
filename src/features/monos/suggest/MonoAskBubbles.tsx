import type { MonoAsk } from "./monoAsks";

type Props = {
  asks: readonly MonoAsk[];
  /** Keeps the row's height while the user types, so the chat above stays put. */
  hidden: boolean;
  onPick: (prompt: string) => void;
};

/** Things to ask a Mono, above its input. Picking one fills the input. */
export function MonoAskBubbles({ asks, hidden, onPick }: Props) {
  return (
    <div
      role="group"
      aria-label="Suggestions"
      data-mono-asks
      className={`flex flex-wrap gap-1.5 pb-2 ${hidden ? "invisible" : ""}`}
    >
      {asks.map(({ label, prompt }) => (
        <button
          key={label}
          type="button"
          title={prompt.trim()}
          onClick={() => onPick(prompt)}
          className="h-7 max-w-full truncate rounded-full border border-content/10 bg-content/5 px-3 text-[12px] text-content/70 backdrop-blur-md transition-colors hover:bg-content/10 hover:text-content focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
        >
          {label}
        </button>
      ))}
    </div>
  );
}

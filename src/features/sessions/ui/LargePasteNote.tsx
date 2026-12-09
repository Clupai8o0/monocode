import { formatPasteSize, type LargePaste } from "../model/largePaste";

type Props = {
  paste: LargePaste;
  onPasteAsText: () => void;
};

export function LargePasteNote({ paste, onPasteAsText }: Props) {
  return (
    <div
      data-large-paste=""
      className="mx-3 mt-1.5 flex min-w-0 items-center gap-2 rounded-md bg-content/7 px-2.5 py-1 text-[11px] leading-4 text-content/55"
    >
      <span className="shrink-0">
        {formatPasteSize(paste.size)} pasted as a file
      </span>
      {paste.firstLine ? (
        <code className="min-w-0 flex-1 truncate font-mono text-[11px] text-content/70">
          {paste.firstLine}
        </code>
      ) : (
        <span className="flex-1" />
      )}
      <button
        type="button"
        onClick={onPasteAsText}
        className="shrink-0 cursor-pointer rounded-xs text-accent hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent"
      >
        Paste as text instead
      </button>
    </div>
  );
}

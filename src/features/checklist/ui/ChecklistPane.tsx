import type { Checklist } from "../model/types";

type Props = {
  checklist?: Checklist;
  onToggle: (index0: number) => void;
};

export function ChecklistPane({ checklist, onToggle }: Props) {
  if (!checklist?.items.length) return null;

  const doneCount = checklist.items.filter((item) => item.done).length;

  return (
    <aside
      data-checklist-pane
      className="@max-lg:hidden flex w-64 shrink-0 flex-col gap-2 overflow-y-auto overscroll-none px-3 py-3 font-sans text-[12.5px]"
    >
      <div>
        <h2 className="text-[13px] font-semibold leading-snug text-content">
          {checklist.title}
        </h2>
        <p className="mt-0.5 text-[11.5px] text-content/50">
          {doneCount} of {checklist.items.length} done
        </p>
      </div>
      <ul className="flex flex-col gap-2">
        {checklist.items.map((item, index) => (
          <li
            key={index}
            data-checklist-item
            {...(item.done ? { "data-done": "" } : {})}
            className="flex items-start gap-2"
          >
            <input
              type="checkbox"
              className="mt-0.5 size-3.5 shrink-0 rounded border-content/25 accent-accent"
              checked={item.done}
              onChange={() => onToggle(index)}
              aria-label={item.text}
            />
            <button
              type="button"
              onClick={() => onToggle(index)}
              className={`min-w-0 flex-1 text-left leading-snug focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-accent ${
                item.done
                  ? "text-content/50 line-through decoration-content/35"
                  : "text-content/85"
              }`}
            >
              {item.text}
              {item.who ? (
                <span className="ml-1.5 text-[10.5px] font-medium text-content/40">
                  {item.who}
                </span>
              ) : null}
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}
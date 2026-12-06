/**
 * Slot 3: merging a chat's branch back would conflict. Nothing was changed;
 * the agent can merge the target into its branch and resolve the files.
 */
export function MergeConflictCard({
  target,
  conflicts,
  onAskAgent,
  onDismiss,
}: {
  target: string;
  conflicts: readonly string[];
  onAskAgent?: () => void;
  onDismiss: () => void;
}) {
  const count = conflicts.length;
  return (
    <div
      role="status"
      data-merge-conflict
      className="rounded-xl border border-content/6 bg-content/3 px-3 py-2.5 font-sans"
    >
      <p className="text-[12px] font-medium text-content/80">
        Merging into {target} would conflict
        {count ? ` in ${count} ${count === 1 ? "file" : "files"}` : ""}
      </p>
      <p className="mt-0.5 text-[11px] text-content/50">Nothing was changed.</p>
      {count ? (
        <ul className="scrollbar-none mt-2 max-h-40 overflow-y-auto">
          {conflicts.map((path) => (
            <li
              key={path}
              title={path}
              className="truncate py-0.5 font-mono text-[12px] text-content/70"
            >
              {path}
            </li>
          ))}
        </ul>
      ) : null}
      <div className="mt-2 flex justify-end gap-1">
        <button
          type="button"
          onClick={onDismiss}
          className="h-7 rounded-md px-2.5 text-[11px] text-content/50 hover:bg-content/8 hover:text-content"
        >
          Dismiss
        </button>
        {onAskAgent ? (
          <button
            type="button"
            title={`Ask the agent to merge ${target} into its branch and resolve the conflicts`}
            onClick={onAskAgent}
            className="h-7 rounded-md bg-content/8 px-2.5 text-[11px] font-medium text-content/75 hover:bg-content/12 hover:text-content"
          >
            Ask the agent to fix
          </button>
        ) : null}
      </div>
    </div>
  );
}

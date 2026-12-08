import { useState } from "react";

export const VERIFY_COMMAND_MAX = 2000;

type Props = {
  initial: string;
  /** Gets the trimmed command, or "" to remove it. Rejects with the reason a save failed. */
  onSave: (command: string) => Promise<void>;
  onCancel: () => void;
};

/** One-field form for a project's Operator verify command. */
export function VerifyCommandForm({ initial, onSave, onCancel }: Props) {
  const [value, setValue] = useState(initial);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  return (
    <form
      noValidate
      className="w-full"
      onSubmit={(event) => {
        event.preventDefault();
        if (saving) {
          return;
        }
        const command = value.trim();
        if (command.length > VERIFY_COMMAND_MAX) {
          setError("Keep the command under 2,000 characters.");
          return;
        }
        setSaving(true);
        onSave(command).then(
          () => setSaving(false),
          (failure: unknown) => {
            setSaving(false);
            setError(failure instanceof Error ? failure.message : String(failure));
          },
        );
      }}
    >
      <label
        htmlFor="operator-verify-command"
        className="mb-1.5 block px-1 text-xs font-medium text-content/85"
      >
        Verify command
      </label>
      <input
        id="operator-verify-command"
        value={value}
        autoFocus
        spellCheck={false}
        autoComplete="off"
        placeholder="npm test"
        aria-invalid={error ? true : undefined}
        onChange={(event) => {
          setValue(event.target.value);
          setError(null);
        }}
        className="w-full rounded-lg border border-content/10 bg-content/5 px-2.5 py-1.5 font-mono text-[12px] text-content outline-none ring-accent/40 focus:ring-1"
      />
      <p className="mt-2 px-1 text-[11px] leading-snug text-content/45">
        Runs in a worker's checkout before its task counts as done. Leave empty
        to skip.
      </p>
      {error ? (
        <p role="alert" className="mt-2 px-1 text-xs text-red-400">
          {error}
        </p>
      ) : null}
      <div className="mt-3 flex items-center justify-between gap-2">
        <button
          type="button"
          onClick={onCancel}
          className="rounded px-2 py-1.5 text-xs text-content/50 hover:bg-content/5 hover:text-content focus-visible:outline-2 focus-visible:outline-accent"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving}
          className="primary-action flex shrink-0 items-center rounded-md border border-transparent px-2.5 py-1 text-[12px] focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default"
        >
          Save
        </button>
      </div>
    </form>
  );
}

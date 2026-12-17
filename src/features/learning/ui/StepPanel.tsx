import { useState } from "react";
import { openUrl } from "@tauri-apps/plugin-opener";
import { openPathWithDefaultApp, readTextFile } from "../../../platform/tauri/fs";
import { Check, X } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { resolveNotePath } from "../model/packs";
import { recordStepDone } from "../model/progress";
import { requestLearnChat, teachPrompt } from "../model/tutor";
import type { LoadedPack, PackStep, PackUnit } from "../model/types";

type Props = {
  pack: LoadedPack;
  unit: PackUnit;
  selected?: string;
  onSelect: (id: string) => void;
  done: Set<string>;
  onClose: () => void;
};

export function StepPanel({ pack, unit, selected, done, onSelect, onClose }: Props)
{
  const isDone = (step: PackStep) => done.has(`${pack.pack.slug}/${step.id}`);
  const step = unit.steps.find((step) => step.id === selected) ?? unit.steps[0];
  return (
    <aside aria-label="Steps" className="learn-panel w-[360px] shrink-0 overflow-auto overscroll-contain border-l border-stroke bg-background-base p-5 text-sm">
      <header className="mb-4 flex items-center justify-between gap-2">
        <h2 className="min-w-0 font-semibold break-words">{unit.title}</h2>
        <button aria-label="Close steps" className="rounded-md p-1 hover:bg-selection" onClick={onClose}>
          <X className="size-4" />
        </button>
      </header>
      {unit.steps.map((item) => (
        <button
          key={item.id}
          aria-pressed={item.id === step.id}
          className="flex w-full items-center gap-2 rounded-lg px-2 py-2 text-left hover:bg-selection-subtle aria-pressed:bg-selection"
          onClick={() => onSelect(item.id)}
        >
          {isDone(item)
            ? <Check aria-label="Done" className="size-4 shrink-0 text-diff-add-fg" />
            : <span className="size-4 shrink-0 rounded-full border border-content/25" />}
          <span className="min-w-0 break-words">{item.title}</span>
        </button>
      ))}
      {step && (
        <StepActions
          key={JSON.stringify([step.id, step.note])}
          pack={pack}
          unit={unit}
          step={step}
          complete={isDone(step)}
        />
      )}
    </aside>
  );
}

function StepActions({ pack, unit, step, complete }: Pick<Props, "pack" | "unit"> & {
  step: PackStep;
  complete: boolean;
})
{
  const [text, setText] = useState<string>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const path = step.note ? resolveNotePath(pack, step.note) : undefined;
  const video = step.video?.url;
  const exercise = step.exercise?.url;
  async function run(action: () => Promise<void>)
  {
    setError("");
    try {
      await action();
    } catch (err) {
      setError(String(err));
    }
  }
  async function readNote()
  {
    if (path) {
      setReading(true);
      await run(async () => setText(await readTextFile(path)));
      setReading(false);
    }
  }
  return (
    <div className="mt-5 space-y-3">
      {step.minutes != null && <div className="text-xs text-content/55">{step.minutes} min</div>}
      <div className="flex flex-wrap gap-2">
        {video && (
          <SecondaryButton title={step.video?.label} onClick={() => run(() => openUrl(video))}>Watch</SecondaryButton>
        )}
        {path && (
          <SecondaryButton disabled={reading} onClick={readNote}>{reading ? "Reading…" : "Read note"}</SecondaryButton>
        )}
        <SecondaryButton onClick={() => requestLearnChat({
          cwd: pack.dir, title: `Learn · ${step.title}`, prompt: teachPrompt(pack, unit, step),
        })}>Teach me</SecondaryButton>
        {exercise && (
          <SecondaryButton title={step.exercise?.title} onClick={() => run(() => openUrl(exercise))}>Exercise</SecondaryButton>
        )}
      </div>
      <button
        disabled={complete}
        className="learn-primary disabled:opacity-60"
        onClick={() => recordStepDone(pack.pack.slug, step.id)}
      >
        {complete ? "Done" : `Mark done · +${step.xp} XP`}
      </button>
      {error && <p role="alert" className="break-words text-diff-del-fg">{error}</p>}
      {path && text !== undefined && (
        <>
          <SecondaryButton onClick={() => run(() => openPathWithDefaultApp(path))}>Open in app</SecondaryButton>
          <AgentMarkdown text={text} documentPath={path} cwd={pack.dir} preview allowRemoteMedia={false} />
        </>
      )}
    </div>
  );
}

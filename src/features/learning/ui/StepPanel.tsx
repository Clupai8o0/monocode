import { useEffect, useMemo, useRef, useState } from "react";
import { openUrl, revealItemInDir } from "@tauri-apps/plugin-opener";
import {
  listExternalEditors, openInExternalEditor, openPathWithDefaultApp, readTextFile, textVersion,
} from "../../../platform/tauri/fs";
import { Check, ExternalLink, LoaderCircle, X } from "../../../shared/ui/icons";
import { SecondaryButton } from "../../../shared/ui/SecondaryButton";
import { AgentMarkdown } from "../../sessions/ui/AgentMarkdown";
import { cancelExercise, exerciseRunnable, openExercise, runExercise } from "../model/exercise";
import { resolveNotePath } from "../model/packs";
import { recordStepDone, recordStepUndone } from "../model/progress";
import { isRecord, jsonStore } from "../model/storage";
import { requestLearnChat, teachPrompt } from "../model/tutor";
import { EXERCISE_XP, type LoadedPack, type PackLink, type PackStep, type PackUnit } from "../model/types";

type Props = {
  pack: LoadedPack;
  unit: PackUnit;
  selected?: string;
  onSelect: (id: string) => void;
  done: Set<string>;
  exercisesPassed?: Set<string>;
  onClose: () => void;
};

const trust = jsonStore("monocode.learn.trust", value => isRecord(value) ? value : {});

function openNote(path: string)
{
  return /\.(md|markdown|txt)$/i.test(path) ? openPathWithDefaultApp(path) : revealItemInDir(path);
}

export function LearnLinks({ links, collapse = false }: { links?: PackLink[]; collapse?: boolean })
{
  const [expanded, setExpanded] = useState(false);
  const [error, setError] = useState("");
  if (!links?.length) {
    return null;
  }
  async function open(url: string)
  {
    setError("");
    try {
      await openUrl(url);
    } catch (err) {
      setError(String(err));
    }
  }
  const grouped = collapse && links.length > 3;
  return (
    <div className="learn-links">
      {grouped && (
        <SecondaryButton aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>Links</SecondaryButton>
      )}
      {(!grouped || expanded) && links.map(({ url, label }, index) => (
        <SecondaryButton key={index} title={url} onClick={() => open(url)}>
          <span>{label?.trim() || new URL(url).hostname}</span>
          <ExternalLink className="size-3 shrink-0" aria-hidden />
        </SecondaryButton>
      ))}
      {error && <p role="alert" className="break-words text-diff-del-fg">{error}</p>}
    </div>
  );
}

export function StepPanel({ pack, unit, selected, done, exercisesPassed, onSelect, onClose }: Props)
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
          passed={!!exercisesPassed?.has(`${pack.pack.slug}/${step.id}`)}
        />
      )}
    </aside>
  );
}

function StepActions({ pack, unit, step, complete, passed }: Pick<Props, "pack" | "unit"> & {
  step: PackStep;
  complete: boolean;
  passed: boolean;
})
{
  const [text, setText] = useState<string>();
  const [reading, setReading] = useState(false);
  const [error, setError] = useState("");
  const path = step.note ? resolveNotePath(pack, step.note) : undefined;
  const video = step.video?.url;
  const exercise = step.exercise?.url;
  const runnable = step.exercise && exerciseRunnable(step.exercise);
  // Trust covers this folder and these commands. A refresh can change a command
  // while the previous confirmation is visible.
  const commands = useMemo(() => JSON.stringify([pack.dir, pack.pack.slug, ...pack.pack.units.flatMap(unit =>
    unit.steps.filter(item => item.exercise?.test).map(item => [item.id, item.exercise?.test]),
  )]), [pack.dir, pack.pack]);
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
        {!runnable && exercise && (
          <SecondaryButton title={step.exercise?.title} onClick={() => run(() => openUrl(exercise))}>Exercise</SecondaryButton>
        )}
      </div>
      <LearnLinks links={step.links} />
      {runnable && <Exercise key={commands} commands={commands} pack={pack} step={step} passed={passed} />}
      {complete ? (
        <button className="min-h-8 rounded-md px-2 text-xs text-content/60 hover:bg-selection hover:text-content"
          onClick={() => recordStepUndone(pack.pack.slug, step.id)}>
          Mark not done
        </button>
      ) : (
        <button className="learn-primary" onClick={() => recordStepDone(pack.pack.slug, step.id)}>
          Mark done · +{step.xp} XP
        </button>
      )}
      {error && <p role="alert" className="break-words text-diff-del-fg">{error}</p>}
      {path && text !== undefined && (
        <>
          <SecondaryButton onClick={() => run(() => openNote(path))}>Open in app</SecondaryButton>
          <AgentMarkdown text={text} documentPath={path} cwd={pack.dir} preview allowRemoteMedia={false} />
        </>
      )}
    </div>
  );
}

function Exercise({ pack, step, passed, commands }: {
  pack: LoadedPack;
  step: PackStep;
  passed: boolean;
  commands: string;
})
{
  const slug = pack.pack.slug;
  const [hash, setHash] = useState<string>();
  const [confirming, setConfirming] = useState(false);
  const activeRun = useRef<{ id: string; cancelling: boolean } | undefined>(undefined);
  const [busy, setBusy] = useState<"opening" | "running" | "cancelling">();
  const [error, setError] = useState("");
  const [result, setResult] = useState<{ ok: boolean; output: string; first: boolean }>();

  useEffect(() => {
    // If hashing is unavailable, require confirmation on every run.
    void textVersion(commands).then(setHash, () => setHash(""));
  }, [commands]);

  useEffect(() => () => {
    // Leaving this step removes the only Cancel button for the run.
    if (activeRun.current && !activeRun.current.cancelling) {
      void cancelExercise(activeRun.current.id).catch(() => {});
    }
    activeRun.current = undefined;
  }, []);

  async function open()
  {
    setBusy("opening");
    setError("");
    try {
      const { scratch, file } = await openExercise(pack, step);
      const [editor] = await listExternalEditors();
      if (editor) {
        await openInExternalEditor(editor.id, scratch);
      } else {
        await revealItemInDir(file);
      }
    } catch (err) {
      setError(String(err));
    } finally {
      setBusy(undefined);
    }
  }

  async function test(approved: boolean)
  {
    if (approved) {
      setConfirming(false);
      if (hash) {
        trust.write({ ...trust.read(), [slug]: hash });
      }
    } else if (!hash || trust.read()[slug] !== hash) {
      setConfirming(true);
      return;
    }
    const request = { id: `learn-${crypto.randomUUID()}`, cancelling: false };
    activeRun.current = request;
    setBusy("running");
    setError("");
    setResult(undefined);
    try {
      const run = await runExercise(pack, step, request.id);
      if (activeRun.current === request && !request.cancelling) {
        const output = run.output.trimEnd().split(/\r?\n/).slice(-40).join("\n");
        setResult({ ok: run.passed, first: !passed, output });
      }
    } catch (err) {
      if (activeRun.current === request && !request.cancelling) {
        setError(String(err));
      }
    } finally {
      if (activeRun.current === request) {
        activeRun.current = undefined;
        setBusy(undefined);
      }
    }
  }

  async function cancel()
  {
    const request = activeRun.current;
    if (!request || busy === "cancelling") {
      return;
    }
    request.cancelling = true;
    setBusy("cancelling");
    setError("");
    try {
      await cancelExercise(request.id);
      if (activeRun.current === request) {
        activeRun.current = undefined;
        setBusy(undefined);
      }
    } catch (err) {
      if (activeRun.current === request) {
        // The runner discards the grade as soon as cancellation is requested.
        setBusy("running");
        setError(String(err));
      }
    }
  }

  return (
    <section className="space-y-2 rounded-xl bg-selection-subtle p-3">
      <h3 className="font-medium break-words">{step.exercise?.title}</h3>
      <div className="flex flex-wrap items-center gap-2">
        <button className="learn-secondary disabled:opacity-50" disabled={!!busy} onClick={open}>
          {busy === "opening" ? "Opening…" : "Open files"}
        </button>
        {busy === "running" || busy === "cancelling" ? (
          <>
            <span role="status" className="flex items-center gap-1 text-xs text-content/65">
              <LoaderCircle className="size-4 motion-safe:animate-spin" />
              {busy === "running" ? "Running…" : "Stopping…"}
            </span>
            <SecondaryButton onClick={cancel} disabled={busy === "cancelling"}>Cancel</SecondaryButton>
          </>
        ) : !confirming && (
          <button className="learn-secondary disabled:opacity-50" disabled={!!busy || hash === undefined}
            onClick={() => test(false)}>Run tests</button>
        )}
      </div>
      {confirming && (
        <div className="space-y-2 text-xs">
          <p role="alert">
            This pack runs <code dir="ltr" className="whitespace-pre-wrap [overflow-wrap:anywhere]">{step.exercise?.test}</code> on your Mac. Only run packs you trust.
          </p>
          <div className="flex items-center gap-2">
            <button className="learn-primary disabled:opacity-50" disabled={!!busy} onClick={() => test(true)}>Trust and run</button>
            <SecondaryButton onClick={() => setConfirming(false)}>Cancel</SecondaryButton>
          </div>
        </div>
      )}
      {error && <p role="alert" className="text-xs break-words text-diff-del-fg">{error}</p>}
      {result && (
        <div role="status" className="text-xs">
          {result.ok ? (
            <span className="text-diff-add-fg">Passed{result.first && passed && ` · +${step.exercise?.xp ?? EXERCISE_XP} XP`}</span>
          ) : (
            <><span className="text-diff-del-fg">Failed</span> · These cards come back on your phone</>
          )}
        </div>
      )}
      {result?.output && (
        <details className="text-xs">
          <summary className="cursor-pointer py-2 text-content/65 hover:text-content">Test output</summary>
          <pre className="max-h-64 overflow-auto rounded-lg bg-background-base p-3 font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
            {result.output}
          </pre>
        </details>
      )}
    </section>
  );
}

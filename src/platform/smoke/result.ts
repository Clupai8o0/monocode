import type { SmokeResult, StepRecord } from "./types";

export function createSmokeResult(
  name: string,
  launchedAtMs: number,
  /** A result saved before a `reload` step, to carry on from. */
  from?: SmokeResult,
): {
  result: SmokeResult;
  mark: (label: string, ms: number) => void;
  rss: (label: string, bytes: number) => void;
  addSnapshot: (fileName: string) => void;
  addStep: (step: StepRecord) => void;
  addTimings: (partial: Record<string, number>) => void;
  setOk: (ok: boolean) => void;
} {
  const marks: Record<string, number> = { ...from?.marks };
  const rss: Record<string, number> = { ...from?.rss };
  const timings: Record<string, number> = { ...from?.timings };
  const snapshots: string[] = [...(from?.snapshots ?? [])];
  const steps: StepRecord[] = [...(from?.steps ?? [])];
  const result: SmokeResult = {
    name,
    ok: from?.ok ?? true,
    launchedAtMs,
    marks,
    rss,
    timings,
    steps,
    snapshots,
  };

  return {
    result,
    mark(label, ms) {
      marks[label] = ms;
    },
    rss(label, bytes) {
      rss[label] = bytes;
    },
    addSnapshot(fileName) {
      snapshots.push(fileName);
    },
    addStep(step) {
      steps.push(step);
    },
    addTimings(partial) {
      Object.assign(timings, partial);
    },
    setOk(ok) {
      result.ok = ok;
    },
  };
}

export function serializeSmokeResult(result: SmokeResult): string {
  return JSON.stringify(result, null, 2);
}

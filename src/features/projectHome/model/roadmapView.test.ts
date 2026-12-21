import { expect, it } from "vitest";
import { splitPhases } from "./roadmapView";
import type { PhaseStatus, PlanPhase } from "./types";

it("keeps file order within active, upcoming and completed phases", () => {
  const statuses: PhaseStatus[] = [
    "built",
    "todo",
    "blocked",
    "done",
    "progress",
    "todo",
  ];
  const phases: PlanPhase[] = statuses.map((status, index) => ({
    id: String(index),
    name: status,
    what: "",
    checks: [],
    status,
    statusNote: "",
  }));
  expect(splitPhases(phases)).toEqual({
    active: [phases[2], phases[4]],
    next: [phases[1], phases[5]],
    done: [phases[0], phases[3]],
  });
});

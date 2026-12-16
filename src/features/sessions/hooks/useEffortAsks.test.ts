import { beforeAll, describe, expect, it } from "vitest";
import type { Session } from "../model/session";
import {
  effortBeforeQueueDrain,
  effortSteps,
  newEffortAskState,
} from "./useEffortAsks";
import { withEffortChange } from "../model/effortAsk";
import { setHarnessModels } from "../model/models";
import { projectRuntime } from "../runtime/appRuntimes";
import { flush, setup } from "../runtime/sessionRuntime.testkit";

const model = { id: "claude:opus-5-5" };
const setting = { id: "effort" };

beforeAll(() => {
  setHarnessModels("claude", [
    {
      id: "claude:opus-5-5",
      harness: "claude",
      name: "Claude Opus 5.5",
      nativeId: "claude-opus-5-5",
      settings: [
        {
          id: "effort",
          label: "Reasoning",
          kind: "select",
          value: "high",
          options: [
            { value: "max", label: "Max" },
            { value: "xhigh", label: "Extra High" },
            { value: "high", label: "High" },
            { value: "medium", label: "Medium" },
            { value: "low", label: "Low" },
          ],
        },
      ],
    },
  ]);
});

function session(text: string, busy: boolean, effort = "low"): Session {
  return {
    id: "s1",
    harness: "claude",
    model: model.id,
    modelSettings: { [setting.id]: effort },
    runtimeMode: "full-access",
    title: "t",
    cwd: "/tmp",
    busy,
    blocks: [
      { id: "u1", role: "user", text: "go", sentAt: 1, startedAt: 1 },
      ...(text ? [{ id: "a1", role: "assistant", text }] : []),
    ],
  } as unknown as Session;
}

describe("effortSteps", () => {
  it("changes effort before the runtime starts a queued turn without a React render", async () => {
    const { runtime, port, turns, send } = setup();
    let current = session("", false);
    let previous = runtime.snapshot();
    runtime.subscribe((snapshot) => {
      current = projectRuntime(current, snapshot);
      const change = effortBeforeQueueDrain(current, previous);
      if (change) current = withEffortChange(current, change);
      previous = snapshot;
    });
    const start = port.start.getMockImplementation()!;
    const efforts: string[] = [];
    port.start.mockImplementation((request, sink) => {
      efforts.push(current.modelSettings.effort);
      return start(request, sink);
    });
    send("first");
    turns[0].sink.accepted();
    send("next");
    current = {
      ...current,
      busy: false,
      blocks: session("Effort: low now, high needed (big)", false).blocks,
    };
    turns[0].resolve({ status: "completed" });
    await flush();
    expect(efforts).toEqual(["low", "high"]);
    expect(current.blocks.filter((block) => block.role === "system")).toHaveLength(1);
    turns[1].resolve({ status: "completed" });
    await flush();
  });

  it("raises, then sends on once the new level is in the session", () => {
    const state = newEffortAskState();
    expect(effortSteps([session("", true)], state)).toEqual([]);
    const ended = session("Effort: low now, high needed (big)", false);
    const steps = effortSteps([ended], state);
    expect(steps).toEqual([
      expect.objectContaining({
        kind: "change",
        change: expect.objectContaining({ value: "high", direction: "raised" }),
      }),
    ]);
    const raised = { ...ended, modelSettings: { [setting.id]: "high" } };
    expect(effortSteps([raised], state)).toEqual([
      expect.objectContaining({ kind: "send", text: "Continue at high effort." }),
    ]);
    expect(effortSteps([raised], state)).toEqual([]);
  });

  it("lowers without sending, and a stop cancels the send-on", () => {
    const state = newEffortAskState();
    effortSteps([session("", true, "high")], state);
    const steps = effortSteps(
      [session("Effort: high now, low needed (small)\n\nDone.", false, "high")],
      state,
    );
    expect(steps.map((s) => s.kind)).toEqual(["change"]);

    const stopped = newEffortAskState();
    effortSteps([session("", true)], stopped);
    stopped.stopped.add("s1");
    const after = effortSteps(
      [session("Effort: low now, high needed (big)", false)],
      stopped,
    );
    expect(after.map((s) => s.kind)).toEqual(["change"]);
    expect(stopped.resumes.size).toBe(0);
  });

  it("ignores sessions first seen idle and busy flips without a new turn", () => {
    const state = newEffortAskState();
    const idle = session("Effort: low now, high needed (big)", false);
    expect(effortSteps([idle], state)).toEqual([]);
    effortSteps([session("", true)], state);
    effortSteps([idle], state);
    effortSteps([{ ...idle, busy: true }], state);
    expect(effortSteps([idle], state)).toEqual([]);
  });
});

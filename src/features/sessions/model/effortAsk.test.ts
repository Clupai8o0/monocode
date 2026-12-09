import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { resetHarnessModelOverlays, setHarnessModels } from "./models";
import type { Block, Session } from "./session";
import {
  effortAfterTurn,
  effortChangeFor,
  effortNeededOfBlocks,
  emitEffortChange,
  endedForEffortRaise,
  parseEffortLine,
  parseEffortNeeded,
  resumeIntentFor,
  resumeLevelFor,
  resumeText,
  stoppedAtEffortLine,
  subscribeEffortChanges,
  withEffortChange,
  workedPastEffortLine,
  type EffortChange,
} from "./effortAsk";

const LINE = "Effort: high now, xhigh needed (hard debugging).";

function block(
  role: Block["role"],
  text: string,
  extra?: Partial<Block>,
): Block {
  return { id: crypto.randomUUID(), role, text, ...extra };
}

function session(blocks: Block[], extra?: Partial<Session>): Session {
  return {
    id: "s1",
    harness: "claude",
    model: "claude:opus-5-5",
    modelSettings: { effort: "high" },
    blocks,
    ...extra,
  } as Session;
}

// Claude's effort options come from its live catalog, listed high to low.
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
            { value: "low", label: "Low" },
          ],
        },
      ],
    },
  ]);
  setHarnessModels("codex", [
    {
      id: "codex:low-to-high",
      harness: "codex",
      name: "Low To High",
      nativeId: "low-to-high",
      settings: [
        {
          id: "effort",
          label: "Reasoning",
          kind: "select",
          value: "low",
          options: [
            { value: "off", label: "Off" },
            { value: "low", label: "Low" },
            { value: "high", label: "High" },
            { value: "max", label: "Max" },
          ],
        },
      ],
    },
  ]);
});

afterAll(() => {
  resetHarnessModelOverlays();
});

describe("parseEffortLine and parseEffortNeeded", () => {
  it("reads now and needed from the first non-empty line", () => {
    expect(parseEffortLine(`\n\n${LINE}\nMore text`)).toEqual({
      now: "high",
      needed: "xhigh",
    });
    expect(parseEffortNeeded(`\n\n${LINE}\nMore text`)).toBe("xhigh");
  });

  it("ignores markdown around the line", () => {
    expect(parseEffortNeeded("**Effort: `low` now, _High_ needed (x)**")).toBe(
      "high",
    );
  });

  it("only looks at the first line", () => {
    expect(parseEffortNeeded(`Some answer\n${LINE}`)).toBeNull();
  });

  it("reads the first line of a long reply", () => {
    expect(parseEffortNeeded(`${LINE}\n${"word ".repeat(20_000)}`)).toBe(
      "xhigh",
    );
  });

  it("rejects lines that only look alike", () => {
    expect(parseEffortNeeded("Effort: high")).toBeNull();
    expect(parseEffortNeeded("The effort: high now, xhigh needed")).toBeNull();
    expect(parseEffortNeeded("")).toBeNull();
  });
});

describe("effortNeededOfBlocks", () => {
  it("finds the line on an earlier block when tools followed it", () => {
    expect(
      effortNeededOfBlocks([
        block("assistant", LINE),
        block("tool", "Effort: low now, max needed (not a reply)"),
        block("assistant", "All done."),
      ]),
    ).toBe("xhigh");
  });

  it("prefers the latest line in the turn", () => {
    expect(
      effortNeededOfBlocks([
        block("assistant", LINE),
        block("assistant", "Effort: high now, max needed (worse than it looked)"),
      ]),
    ).toBe("max");
  });
});

describe("effortChangeFor", () => {
  const ask = [block("user", "go"), block("assistant", LINE)];

  it("raises to a higher option of the model", () => {
    expect(effortChangeFor(session(ask))).toMatchObject({
      settingId: "effort",
      value: "xhigh",
      direction: "raised",
    });
  });

  it("lowers to a lower option of the model", () => {
    expect(
      effortChangeFor(session(ask, { modelSettings: { effort: "max" } })),
    ).toMatchObject({ value: "xhigh", direction: "lowered" });
  });

  it("raises to Extra High at most, and leaves a manual Max alone", () => {
    const max = [
      block("user", "go"),
      block("assistant", "Effort: high now, max needed (x)"),
    ];
    expect(effortChangeFor(session(max))?.value).toBe("xhigh");
    expect(
      effortChangeFor(session(max, { modelSettings: { effort: "max" } })),
    ).toBeNull();
  });

  it("does nothing when the session is already there", () => {
    expect(
      effortChangeFor(session(ask, { modelSettings: { effort: "xhigh" } })),
    ).toBeNull();
  });

  it("leaves a legacy effort it cannot rank alone", () => {
    expect(
      effortChangeFor(session(ask, { modelSettings: { effort: "ultracode" } })),
    ).toBeNull();
  });

  it("ignores a level the model does not offer", () => {
    const blocks = [
      block("user", "go"),
      block("assistant", "Effort: high now, turbo needed (x)"),
    ];
    expect(effortChangeFor(session(blocks))).toBeNull();
  });

  it("works when options run low to high, for other harnesses", () => {
    const blocks = [
      block("user", "go"),
      block("assistant", "Effort: low now, max needed (x)"),
    ];
    const codex = {
      harness: "codex",
      model: "codex:low-to-high",
    } as const;
    expect(
      effortChangeFor(
        session(blocks, { ...codex, modelSettings: { effort: "low" } }),
      )?.value,
      // Max is held to the highest option under Extra High.
    ).toBe("high");
    expect(
      effortChangeFor(
        session(blocks, { ...codex, modelSettings: { effort: "off" } }),
      )?.direction,
    ).toBe("raised");
  });

  it("uses the model's default when the session has no value", () => {
    expect(effortChangeFor(session(ask, { modelSettings: {} }))?.value).toBe(
      "xhigh",
    );
  });

  it("ignores a line from before the user's last message", () => {
    expect(
      effortChangeFor(session([...ask, block("user", "next")])),
    ).toBeNull();
  });

  it("does not count a mid-turn follow-up or a queued message as a new turn", () => {
    const followUp = block("user", "also this", { sentAt: 1 });
    expect(effortChangeFor(session([...ask, followUp]))?.value).toBe("xhigh");

    const queued = block("user", "later");
    expect(
      effortChangeFor(
        session([...ask, queued], {
          queuedMessages: [
            { blockId: queued.id },
          ] as Session["queuedMessages"],
        }),
      )?.value,
    ).toBe("xhigh");
  });

  it("reads a plan-mode reply moved to a plan block", () => {
    const blocks = [block("user", "go"), block("plan", `${LINE}\n\n# Plan`)];
    expect(effortChangeFor(session(blocks))?.value).toBe("xhigh");
  });

  it("skips ephemeral runs, pending switches and unknown models", () => {
    expect(effortChangeFor(session(ask, { ephemeral: true }))).toBeNull();
    expect(
      effortChangeFor(
        session(ask, { pendingSwitch: {} as Session["pendingSwitch"] }),
      ),
    ).toBeNull();
    expect(effortChangeFor(session(ask, { model: "nope" }))).toBeNull();
  });
});

describe("withEffortChange", () => {
  const change: EffortChange = {
    settingId: "effort",
    value: "xhigh",
    direction: "raised",
  };

  it("keeps other settings and leaves a note", () => {
    const before = session([block("user", "go")], {
      modelSettings: { effort: "high", fast: "true" },
    });
    const after = withEffortChange(before, change);
    expect(after.modelSettings).toEqual({ effort: "xhigh", fast: "true" });
    expect(after.blocks.at(-1)).toMatchObject({
      role: "system",
      text: "Effort raised to xhigh (model asked)",
    });
  });

  it("words a lowering", () => {
    const after = withEffortChange(session([]), {
      ...change,
      value: "low",
      direction: "lowered",
    });
    expect(after.blocks.at(-1)?.text).toBe(
      "Effort lowered to low (model asked)",
    );
  });
});

describe("stoppedAtEffortLine and workedPastEffortLine", () => {
  it("continues when commentary and final repeat the bare effort raise", () => {
    const blocks = [
      block("assistant", LINE),
      block("reasoning", "stop here"),
      block("assistant", LINE),
    ];
    const stopped = session([block("user", "fix handoffs"), ...blocks]);
    expect(stoppedAtEffortLine(blocks)).toBe(true);
    expect(resumeLevelFor(stopped, effortChangeFor(stopped))).toBe("xhigh");
    expect(workedPastEffortLine(blocks)).toBe(false);
  });

  it("allows duplicate bare lines within one message, but rejects completed work", () => {
    expect(
      stoppedAtEffortLine([block("assistant", `${LINE}\n\n${LINE}`)]),
    ).toBe(true);
    expect(
      workedPastEffortLine([block("assistant", `${LINE}\n\n${LINE}`)]),
    ).toBe(false);
    expect(
      stoppedAtEffortLine([
        block("assistant", "Work done."),
        block("assistant", LINE),
      ]),
    ).toBe(false);
  });

  it("is true when the reply is the line alone", () => {
    expect(
      stoppedAtEffortLine([
        block("reasoning", "hm"),
        block("assistant", LINE),
      ]),
    ).toBe(true);
  });

  it("allows status notes before the line", () => {
    expect(
      stoppedAtEffortLine([
        block("system", "Compacted"),
        block("assistant", LINE),
      ]),
    ).toBe(true);
  });

  it("is false for a short finished answer after the line, or on it", () => {
    expect(
      stoppedAtEffortLine([block("assistant", `${LINE}\nNo findings.`)]),
    ).toBe(false);
    expect(
      stoppedAtEffortLine([block("assistant", `${LINE} No findings.`)]),
    ).toBe(false);
    expect(stoppedAtEffortLine([block("assistant", `**${LINE}**`)])).toBe(true);
  });

  it("is false once the model did work after the line", () => {
    expect(
      stoppedAtEffortLine([block("assistant", LINE), block("tool", "ls")]),
    ).toBe(false);
    expect(
      stoppedAtEffortLine([
        block("assistant", `${LINE}\n${"answer ".repeat(60)}`),
      ]),
    ).toBe(false);
  });

  it("is false when the turn was interrupted after the line", () => {
    expect(
      stoppedAtEffortLine([
        block("assistant", LINE),
        block("system", "Interrupted", { notice: "interrupt" }),
      ]),
    ).toBe(false);
  });

  it("is false when work came before the line", () => {
    expect(
      stoppedAtEffortLine([block("tool", "ls"), block("assistant", LINE)]),
    ).toBe(false);
  });

  it("detects work after the line in workedPastEffortLine", () => {
    const raise = "Effort: low now, high needed (prod data removal).";
    expect(
      workedPastEffortLine([block("assistant", raise), block("tool", "Edit")]),
    ).toBe(true);
    expect(
      workedPastEffortLine([block("assistant", `${raise}\n\nFixing it now.`)]),
    ).toBe(true);
    expect(
      workedPastEffortLine([
        block("assistant", raise),
        block("reasoning", "hm"),
      ]),
    ).toBe(false);
    expect(workedPastEffortLine([block("assistant", raise)])).toBe(false);
    expect(
      workedPastEffortLine([block("assistant", "Done."), block("tool", "Edit")]),
    ).toBe(false);
  });
});

describe("resumeLevelFor", () => {
  const stopped = [block("user", "build it"), block("assistant", LINE)];
  const staleLine = "Effort: low now, high needed (big build).";
  const stale = (first: string, extra?: Partial<Session>) =>
    session([block("user", first), block("assistant", staleLine)], extra);

  it("sends the turn on at the new level when the model stopped for a raise", () => {
    const s = session(stopped);
    expect(resumeLevelFor(s, effortChangeFor(s))).toBe("xhigh");
    expect(resumeText("xhigh")).toBe("Continue at xhigh effort.");
  });

  it("does not send on when the line asked for less", () => {
    const s = session(
      [
        block("user", "x"),
        block("assistant", "Effort: max now, low needed (x)."),
      ],
      { modelSettings: { effort: "max" } },
    );
    expect(resumeLevelFor(s, effortChangeFor(s))).toBeNull();
  });

  it("does not send on when the user already queued a message", () => {
    const s = session(stopped, {
      queuedMessages: [{ blockId: "other" }] as Session["queuedMessages"],
    });
    expect(resumeLevelFor(s, effortChangeFor(s))).toBeNull();
  });

  it("does not send on when the model did the work anyway", () => {
    const s = session([
      ...stopped,
      block("tool", "ls"),
      block("assistant", "Done."),
    ]);
    expect(resumeLevelFor(s, effortChangeFor(s))).toBeNull();
  });

  it("sends on once when the session already has the needed level", () => {
    expect(resumeLevelFor(stale("build it"), null)).toBe("high");
  });

  it("never answers its own send without a change, so a stale level cannot loop", () => {
    expect(resumeLevelFor(stale(resumeText("high")), null)).toBeNull();
  });

  it("follows the line, not the session: a stale low asking medium still resumes", () => {
    const s = session(
      [
        block("user", "x"),
        block("assistant", "Effort: low now, medium needed (x)."),
      ],
      { modelSettings: { effort: "high" } },
    );
    const change = effortChangeFor(s);
    expect(resumeLevelFor(s, change)).toBe(change?.value ?? "high");
  });

  it("is null when the line did not ask for more or the model kept working", () => {
    expect(
      resumeLevelFor(
        session([
          block("user", "x"),
          block("assistant", "Effort: high now, high needed (x)."),
        ]),
        null,
      ),
    ).toBeNull();
    expect(
      resumeLevelFor(
        session([
          block("user", "x"),
          block("assistant", staleLine),
          block("tool", "ls"),
        ]),
        null,
      ),
    ).toBeNull();
  });

  it("resumes a plan-mode turn in plan mode", () => {
    const s = session([
      block("user", "plan auth", { intent: "plan" }),
      block("plan", LINE),
    ]);
    expect(resumeLevelFor(s, effortChangeFor(s))).toBe("xhigh");
    expect(resumeIntentFor(s)).toBe("plan");
  });
});

describe("endedForEffortRaise", () => {
  const stopped = [block("user", "build it"), block("assistant", LINE)];

  it("is true for a turn that only stopped on its line for a raise", () => {
    expect(endedForEffortRaise(session(stopped))).toBe(true);
  });

  it("stays true once the change note is in and the effort already raised", () => {
    const s = session(stopped);
    const change = effortChangeFor(s)!;
    expect(endedForEffortRaise(withEffortChange(s, change))).toBe(true);
  });

  it("is true for a stale level that still gets its one send", () => {
    expect(
      endedForEffortRaise(
        session([
          block("user", "x"),
          block("assistant", "Effort: low now, high needed (x)."),
        ]),
      ),
    ).toBe(true);
  });

  it("is false for a finished reply, a lower ask or a worked turn", () => {
    expect(
      endedForEffortRaise(
        session([block("user", "x"), block("assistant", `${LINE} No findings.`)]),
      ),
    ).toBe(false);
    expect(
      endedForEffortRaise(
        session(
          [
            block("user", "x"),
            block("assistant", "Effort: max now, low needed (x)."),
          ],
          { modelSettings: { effort: "max" } },
        ),
      ),
    ).toBe(false);
    expect(
      endedForEffortRaise(
        session([...stopped, block("tool", "ls"), block("assistant", "Done.")]),
      ),
    ).toBe(false);
  });

  it("is false when nothing will be sent on: its own send asked again unchanged", () => {
    expect(
      endedForEffortRaise(
        session([
          block("user", resumeText("high")),
          block("assistant", "Effort: low now, high needed (x)."),
        ]),
      ),
    ).toBe(false);
  });

  it("is true when the send-on already landed before the banner check", () => {
    expect(
      endedForEffortRaise(
        session([...stopped, block("user", resumeText("xhigh"))]),
      ),
    ).toBe(true);
  });

  it("is false once the send-on turn has a reply", () => {
    expect(
      endedForEffortRaise(
        session([
          ...stopped,
          block("user", resumeText("xhigh")),
          block("assistant", "Done."),
        ]),
      ),
    ).toBe(false);
  });

  it("is false when queued messages hold the send-on back", () => {
    expect(
      endedForEffortRaise(
        session(stopped, {
          queuedMessages: [{ blockId: "other" }] as Session["queuedMessages"],
        }),
      ),
    ).toBe(false);
  });

  it("is false for a model without an effort setting, which is never sent on", () => {
    expect(
      endedForEffortRaise(session(stopped, { model: "claude:unknown" })),
    ).toBe(false);
  });

  it("is false for ephemeral sessions", () => {
    expect(endedForEffortRaise(session(stopped, { ephemeral: true }))).toBe(
      false,
    );
  });
});

describe("unsupported levels", () => {
  it("takes the nearest level above one the model lacks", () => {
    const s = session(
      [
        block("user", "x"),
        block("assistant", "Effort: low now, medium needed (x)."),
      ],
      { modelSettings: { effort: "low" } },
    );
    expect(effortChangeFor(s)?.value).toBe("high");
  });
});

describe("a raise asked after a follow-up sent mid-turn", () => {
  const start = block("user", "Motion too slow", { startedAt: 1 });
  const work = [
    start,
    block("assistant", "Effort: high now, medium needed (retune)."),
    block("tool", "Bash"),
    block("user", "Please also get copywriting skills", { sentAt: 2 }),
    block(
      "assistant",
      "Effort: high now, high needed (site).\n\nDoing all five.",
    ),
    block("tool", "Bash"),
  ];
  const followUp = block("user", "Make the apps prettier", { sentAt: 3 });
  const first = block("assistant", "Effort: high now, xhigh needed (copy).");

  it("sends on a bare raise that answers a follow-up, despite work before it", () => {
    const s = session([...work, followUp, first]);
    expect(resumeLevelFor(s, effortChangeFor(s))).toBe("xhigh");
    expect(endedForEffortRaise(s)).toBe(true);
  });

  it("does not send on when the follow-up got a worked reply", () => {
    const s = session([
      ...work,
      followUp,
      block("assistant", "Effort: high now, xhigh needed (x).\n\nDone."),
    ]);
    expect(resumeLevelFor(s, effortChangeFor(s))).toBeNull();
  });
});

describe("effortAfterTurn", () => {
  const bareRaise = [block("user", "build it"), block("assistant", LINE)];

  it("returns change and resume for a raise with a bare line", () => {
    expect(effortAfterTurn(session(bareRaise), { stopped: false })).toEqual({
      change: { settingId: "effort", value: "xhigh", direction: "raised" },
      resume: "xhigh",
    });
  });

  it("returns change and no resume for a lowering", () => {
    const lower = [
      block("user", "typo"),
      block("assistant", "Effort: high now, low needed (simple edit)."),
    ];
    expect(effortAfterTurn(session(lower), { stopped: false })).toEqual({
      change: { settingId: "effort", value: "low", direction: "lowered" },
      resume: null,
    });
  });

  it("returns change and no resume when the reply did work after the line", () => {
    const worked = [
      block("user", "build it"),
      block("assistant", `${LINE}\n\nHere is the fix.`),
    ];
    expect(effortAfterTurn(session(worked), { stopped: false })).toEqual({
      change: { settingId: "effort", value: "xhigh", direction: "raised" },
      resume: null,
    });
  });

  it("does not resume when the user stopped the turn", () => {
    expect(effortAfterTurn(session(bareRaise), { stopped: true })).toEqual({
      change: { settingId: "effort", value: "xhigh", direction: "raised" },
      resume: null,
    });
  });

  it("never picks max for the model", () => {
    const askMax = [
      block("user", "hard"),
      block("assistant", "Effort: high now, max needed (big refactor)."),
    ];
    expect(effortAfterTurn(session(askMax), { stopped: false })).toEqual({
      change: { settingId: "effort", value: "xhigh", direction: "raised" },
      resume: "xhigh",
    });
  });

  it("returns nothing for a non-Claude model without an effort setting", () => {
    expect(
      effortAfterTurn(
        session(bareRaise, {
          harness: "opencode",
          model: "opencode:glm-5",
          modelSettings: {},
        }),
        { stopped: false },
      ),
    ).toEqual({ change: null, resume: null });
  });

  it("returns nothing for ineligible sessions", () => {
    expect(
      effortAfterTurn(session(bareRaise, { ephemeral: true }), {
        stopped: false,
      }),
    ).toEqual({ change: null, resume: null });
    expect(
      effortAfterTurn(
        session(bareRaise, {
          pendingSwitch: {} as Session["pendingSwitch"],
        }),
        { stopped: false },
      ),
    ).toEqual({ change: null, resume: null });
  });
});

describe("subscribeEffortChanges and emitEffortChange", () => {
  it("notifies subscribed listeners until unsubscribed", () => {
    const listener = vi.fn();
    const unsubscribe = subscribeEffortChanges(listener);
    const change: EffortChange = {
      settingId: "effort",
      value: "xhigh",
      direction: "raised",
    };
    emitEffortChange("s1", change);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith("s1", change);

    unsubscribe();
    emitEffortChange("s1", change);
    expect(listener).toHaveBeenCalledTimes(1);
  });
});

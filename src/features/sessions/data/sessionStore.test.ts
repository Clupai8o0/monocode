import {
  appendUser,
  applyHarnessEvents,
} from "../../../integrations/harness/core/apply";
import { describe, expect, it, vi } from "vitest";
import { clearSteering, markSteering } from "../model/steeringMark";
import { mapCodexNotification } from "../../../integrations/harness/providers/codex/codexProtocol";
import { toolCallLabel } from "../model/transcriptActivity";
import {
  newSession,
  type Block,
  type BtwThread,
  type Session,
} from "../model/session";
import {
  backfillClaudeShellCommands,
  backfillCodexShellCommands,
  isPersistableId,
  persistFingerprint,
  recordToSession,
  sanitizeSessionForPersist,
  shouldPersistSession,
  STALE_QUEUE_MS,
} from "./sessionStore";

it("persists sidebar visibility without making the session ephemeral", () => {
  const session = newSession("codex", "/tmp");
  session.blocks = [{ id: "u", role: "user", text: "Review" }];
  const hidden = { ...session, sidebarHidden: true };
  expect(shouldPersistSession(hidden)).toBe(true);
  expect(sanitizeSessionForPersist(hidden).sidebarHidden).toBe(true);
  expect(persistFingerprint(hidden)).not.toBe(persistFingerprint(session));
});

it("keeps model run reports out of session saves and fingerprints", () => {
  const session = newSession("codex", "/tmp");
  const reporting: Session = {
    ...session,
    modelRuns: [{ id: "r1", route: "codex", task: "review", startedAt: 1, expiresAt: 30_001 }],
  };
  expect(persistFingerprint(reporting)).toBe(persistFingerprint(session));
  expect(sanitizeSessionForPersist(reporting)).toEqual(sanitizeSessionForPersist(session));
});

it("fingerprints queued message edits, ordering, errors and pause state", () => {
  const session = newSession("codex", "/tmp");
  const first = { id: "first", text: "One", attachments: [] };
  const second = { id: "second", text: "Two", attachments: [] };
  session.queuedMessages = [first, second];
  const original = persistFingerprint(session);
  expect(
    persistFingerprint({
      ...session,
      queuedMessages: [...session.queuedMessages],
    }),
  ).toBe(original);
  expect(persistFingerprint({ ...session, queueStatus: "paused" })).not.toBe(
    original,
  );
  expect(
    persistFingerprint({ ...session, queuedMessages: [second, first] }),
  ).not.toBe(original);
  expect(
    persistFingerprint({
      ...session,
      queuedMessages: [{ ...first, error: "Offline" }, second],
    }),
  ).not.toBe(original);
  expect(
    persistFingerprint({
      ...session,
      queuedMessages: [{ ...first, text: "Edited" }, second],
    }),
  ).not.toBe(original);
  expect(persistFingerprint({ ...session, queuedMessages: [second] })).not.toBe(
    original,
  );
});

it("keeps host-owned transcripts out of local session storage", () => {
  const session = newSession("codex", "remote://env/home/me/repo");
  session.blocks = [{ id: "turn", role: "user", text: "Continue" }];
  expect(shouldPersistSession(session)).toBe(false);
});

describe("Claude Shell row recovery", () => {
  it("restores only matching placeholder rows and preserves tool output", () => {
    const blocks: Block[] = [
      {
        id: "shell",
        role: "tool",
        text: "Shell",
        tool: {
          callId: "toolu_shell",
          title: "Shell",
          kind: "execute",
          status: "completed",
          detail: "tests passed",
        },
      },
      {
        id: "read",
        role: "tool",
        text: "Read file.ts",
        tool: { callId: "toolu_read", kind: "read" },
      },
    ];
    const command = `npm run check:web ${"--filter tests ".repeat(20)}`.trim();
    const repaired = backfillClaudeShellCommands(blocks, {
      toolu_shell: command,
      toolu_read: "ignore me",
    });
    expect(repaired[0]).toMatchObject({
      text: command,
      tool: { title: command, status: "completed", detail: "tests passed" },
    });
    expect(repaired[1]).toBe(blocks[1]);
    expect(backfillClaudeShellCommands(repaired, {})).toBe(repaired);
  });
});

describe("Codex Shell row recovery", () => {
  it("relabels from the command saved on the row, keeping redactions", () => {
    // The command Codex sent with the item is already on the row as its preview
    // title. Reading it back means whatever Codex redacted stays redacted.
    const redacted = "/usr/bin/zsh -lc 'curl -H \"token=[redacted]\" example'";
    const blocks: Block[] = [
      {
        id: "shell",
        role: "tool",
        text: "Shell",
        tool: {
          callId: "exec-1",
          title: "Shell",
          kind: "execute",
          preview: { kind: "shell", title: redacted },
        },
      },
    ];
    const repaired = backfillCodexShellCommands(blocks);
    expect(repaired[0].text).not.toBe("Shell");
    expect(repaired[0].tool?.preview?.title).toContain("[redacted]");
  });

  it("leaves a row with no usable saved command as it is", () => {
    // A weak preview title names no command, so there is nothing to relabel
    // from and the row keeps its placeholder.
    const blocks: Block[] = [
      {
        id: "shell",
        role: "tool",
        text: "Shell",
        tool: {
          callId: "exec-1",
          title: "Shell",
          kind: "execute",
          preview: { kind: "shell", title: "Shell" },
        },
      },
    ];
    expect(backfillCodexShellCommands(blocks)).toBe(blocks);
  });

  it("labels placeholder rows with the saved command and rebuilds the preview", () => {
    const blocks: Block[] = [
      {
        id: "shell",
        role: "tool",
        text: "Shell",
        tool: {
          callId: "exec-1",
          title: "Shell",
          kind: "execute",
          status: "failed",
          detail: "exit 1",
          preview: {
            kind: "shell",
            title: "rg --files -g AGENTS.md -g '!node_modules'",
          },
        },
      },
      {
        id: "read",
        role: "tool",
        text: "Read file.ts",
        tool: { callId: "exec-2", kind: "read" },
      },
    ];
    const repaired = backfillCodexShellCommands(blocks);
    expect(repaired[0]).toMatchObject({
      text: "Find files",
      tool: {
        title: "Find files",
        status: "failed",
        detail: "exit 1",
        preview: {
          kind: "shell",
          title: "rg --files -g AGENTS.md -g '!node_modules'",
        },
      },
    });
    expect(repaired[1]).toBe(blocks[1]);
    expect(backfillCodexShellCommands(repaired)).toBe(repaired);
  });

  it("keeps the raw command when no readable intent is inferred", () => {
    const blocks: Block[] = [
      {
        id: "shell",
        role: "tool",
        text: "Shell",
        tool: {
          callId: "exec-3",
          title: "Shell",
          kind: "execute",
          preview: { kind: "shell", title: "git commit -m 'Fix shell labels'" },
        },
      },
    ];
    const repaired = backfillCodexShellCommands(blocks);
    expect(repaired[0].text).toBe("git commit -m 'Fix shell labels'");
  });

  // A row repaired from the saved preview has to read the same as one rendered
  // live, or reopening a session would relabel work the user already saw.
  it("labels a recovered row exactly as the live item does", () => {
    // Captured from `codex app-server`: the reported session's middle row was
    // `rg --files -g AGENTS.md`, which Codex labels a path-less `listFiles`.
    const item = {
      type: "commandExecution",
      id: "exec-88885872",
      status: "inProgress",
      command: `/usr/bin/zsh -lc "rg --files -g AGENTS.md -g '"'"'!node_modules'"'"'"`,
      commandActions: [
        {
          type: "listFiles",
          command: "rg --files -g AGENTS.md -g '!node_modules'",
          path: null,
        },
      ],
    };
    let live = newSession("codex", "/home/me/proj");
    live = applyHarnessEvents(
      live,
      mapCodexNotification("item/started", { item }).events,
    );
    const liveRow = live.blocks[0];

    // The same row as the buggy build saved it. No recovered map: the command
    // is already on the row, which is how it reads in production.
    const saved: Block[] = [
      {
        id: "e84ab067",
        role: "tool",
        text: "Shell",
        tool: { ...liveRow.tool, title: "Shell" },
      },
    ];
    const [recovered] = backfillCodexShellCommands(saved);

    expect(recovered.text).not.toBe("Shell");
    expect(recovered.text).toBe(liveRow.text);
    expect(recovered.tool?.title).toBe(liveRow.tool?.title);
    expect(toolCallLabel(recovered, "/home/me/proj")).toBe(
      toolCallLabel(liveRow, "/home/me/proj"),
    );
  });
});

describe("isPersistableId", () => {
  it("accepts alphanumeric ids with hyphens and underscores", () => {
    expect(isPersistableId("acp-session-1")).toBe(true);
    expect(isPersistableId("abc_123")).toBe(true);
  });

  it("rejects filesystem paths", () => {
    expect(isPersistableId("/Users/me/.pi/agent/sessions/abc.jsonl")).toBe(
      false,
    );
  });
});

describe("persisting a subagent's trail", () => {
  const withRun = (steps: Block["agentRun"]) => {
    const session = newSession("claude", "/tmp/project");
    session.blocks = [
      {
        id: "a1",
        role: "tool",
        text: "Correctness review",
        tool: { callId: "agent-1", kind: "agent", status: "completed" },
        agentRun: steps,
      },
    ];
    return sanitizeSessionForPersist(session)?.blocks[0].agentRun;
  };

  it("keeps the run so a reopened session can still be inspected", () => {
    expect(
      withRun({
        name: "Correctness review",
        agentType: "code-reviewer",
        steps: [
          {
            id: "s1",
            kind: "tool",
            text: "Read src/App.tsx",
            toolKind: "read",
            status: "failed",
            detail: "File not found",
          },
          { id: "s2", kind: "message", text: "Nothing to flag." },
        ],
      }),
    ).toEqual({
      name: "Correctness review",
      agentType: "code-reviewer",
      steps: [
        {
          id: "s1",
          kind: "tool",
          text: "Read src/App.tsx",
          toolKind: "read",
          status: "failed",
          detail: "File not found",
        },
        { id: "s2", kind: "message", text: "Nothing to flag." },
      ],
    });
  });

  it("drops steps a provider left malformed", () => {
    expect(
      withRun({
        name: "Correctness review",
        steps: [
          { id: "", kind: "tool", text: "Read" },
          { id: "s2", kind: "bogus", text: "Read" },
          { id: "s3", kind: "tool", text: "Read src/App.tsx" },
        ] as never,
      })?.steps,
    ).toEqual([{ id: "s3", kind: "tool", text: "Read src/App.tsx" }]);
  });

  it("keeps only the tail of a long run", () => {
    const steps = Array.from({ length: 260 }, (_, index) => ({
      id: `s${index}`,
      kind: "tool" as const,
      text: `Read file-${index}.ts`,
    }));
    const saved = withRun({ name: "Correctness review", steps });
    expect(saved?.steps).toHaveLength(100);
    expect(saved?.steps[99].id).toBe("s259");
  });
});

describe("sanitizeSessionForPersist", () => {
  it("persists accepted Mono launches on user turns and fingerprints their addition", () => {
    const session = newSession("codex", "/repo");
    session.blocks = [{ id: "user", role: "user", text: "Review" }];
    const before = persistFingerprint(session);
    const launch = {
      sessionId: "app-review",
      cwd: "/repo",
      title: "Review",
      harness: "codex" as const,
      model: "gpt-6",
    };
    session.blocks = [
      { ...session.blocks[0], monoSpawnedSessions: [launch] },
      {
        id: "reply",
        role: "assistant",
        text: "Started",
        monoSpawnedSessions: [launch],
      },
    ];
    const saved = sanitizeSessionForPersist(session);
    expect(saved.blocks[0].monoSpawnedSessions).toEqual([launch]);
    expect(saved.blocks[1].monoSpawnedSessions).toBeUndefined();
    expect(persistFingerprint(session)).not.toBe(before);
    expect(
      sanitizeSessionForPersist({
        ...session,
        blocks: JSON.parse(JSON.stringify(saved.blocks)),
      }).blocks,
    ).toEqual(saved.blocks);
  });
  it("keeps the stripped /operator turn marker for later turns", () => {
    const submitted = appendUser(
      newSession("codex", "/repo"),
      "list notes",
      [],
      {
        monocode: true,
      },
    );
    expect(sanitizeSessionForPersist(submitted).blocks[0]).toMatchObject({
      role: "user",
      text: "list notes",
      monocode: true,
    });
  });

  it("persists the request ID for an agent-sent follow-up", () => {
    const submitted = appendUser(newSession("codex", "/repo"), "Continue", [], {
      appRequestId: "app-source-request-1",
    });
    expect(sanitizeSessionForPersist(submitted).blocks[0]).toMatchObject({
      text: "Continue",
      appRequestId: "app-source-request-1",
    });
  });

  it("persists the request ID on an unsent agent-created draft", () => {
    const session = newSession("codex", "/repo");
    session.blocks = [
      {
        id: "draft",
        role: "user",
        text: "Review later",
        draft: true,
        appRequestId: "app-source-draft-1",
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[0]).toMatchObject({
      draft: true,
      appRequestId: "app-source-draft-1",
    });
  });

  it("keeps an unsent user turn appended to a started thread", () => {
    const session = newSession("codex", "/repo");
    session.blocks = [
      { id: "sent", role: "user", text: "Start here" },
      { id: "reply", role: "assistant", text: "Done" },
      { id: "draft", role: "user", text: "Explore this", draft: true },
    ];
    expect(sanitizeSessionForPersist(session).blocks).toEqual([
      { id: "sent", role: "user", text: "Start here" },
      { id: "reply", role: "assistant", text: "Done" },
      { id: "draft", role: "user", text: "Explore this", draft: true },
    ]);
  });

  it("persists generated image metadata without binary payloads", () => {
    const session = newSession("codex", "/repo");
    session.blocks = [
      { id: "u", role: "user", text: "Draw this" },
      {
        id: "image",
        role: "image",
        text: "",
        image: {
          path: "/app-data/generated-images/image.png",
          name: "generated-image",
          mimeType: "image/png",
          size: 8,
          alt: "A clean product photo",
        },
      },
    ];

    expect(sanitizeSessionForPersist(session).blocks[1]).toEqual({
      id: "image",
      role: "image",
      text: "",
      image: {
        path: "/app-data/generated-images/image.png",
        name: "generated-image",
        mimeType: "image/png",
        size: 8,
        alt: "A clean product photo",
      },
    });
  });

  it("drops malformed generated image metadata", () => {
    const session = newSession("codex", "/repo");
    session.blocks = [
      { id: "u", role: "user", text: "Draw this" },
      {
        id: "image",
        role: "image",
        text: "",
        image: {
          path: "",
          name: "generated-image",
          mimeType: "image/png",
          size: 0,
        },
      },
    ];

    expect(sanitizeSessionForPersist(session).blocks).toEqual([
      { id: "u", role: "user", text: "Draw this" },
    ]);
  });

  it("persists a removed worktree as an explicit unselected working-copy state", () => {
    const session = newSession("codex", "/repo");
    session.worktreeCwd = "/repo-worktrees/feature";
    session.worktreeRemoved = true;
    session.blocks = [{ id: "u", role: "user", text: "Build feature" }];
    expect(sanitizeSessionForPersist(session)).toMatchObject({
      worktreeCwd: "/repo-worktrees/feature",
      worktreeRemoved: true,
    });
  });

  it("preserves an internal worker's lead, hidden turns, and token metrics", () => {
    const session = {
      ...newSession("claude", "/repo"),
      orchestrationLeadId: "lead",
    };
    session.blocks = [
      {
        id: "u",
        role: "user",
        text: "Bounded assignment",
        internal: true,
        turnMetrics: { inputTokens: 100, outputTokens: 20 },
      },
    ];
    const saved = sanitizeSessionForPersist(session);
    expect(saved.blocks[0]).toMatchObject({
      orchestrationLeadId: "lead",
      internal: true,
      turnMetrics: { inputTokens: 100, outputTokens: 20 },
    });
    expect(session.blocks[0].orchestrationLeadId).toBeUndefined();
    expect(
      sanitizeSessionForPersist({
        ...session,
        orchestrationLeadId: undefined,
        blocks: saved.blocks,
      }).blocks[0],
    ).toEqual(saved.blocks[0]);
  });
  it("persists model provenance recorded on a user turn", () => {
    const session = newSession("claude", "/tmp/project", "claude:opus-5");
    session.blocks = [
      {
        id: "u1",
        role: "user",
        text: "remember this",
        turnModel: {
          harness: "claude",
          id: "claude:opus-5",
          name: "Claude Opus 5",
        },
      },
    ];

    expect(sanitizeSessionForPersist(session).blocks[0]?.turnModel).toEqual({
      harness: "claude",
      id: "claude:opus-5",
      name: "Claude Opus 5",
    });
  });

  it("persists a BTW thread's model and provider settings", () => {
    const session = newSession("codex", "/tmp/project");
    const thread: BtwThread = {
      id: "btw-1",
      sourceEndBlockId: "u1",
      createdAt: 1,
      updatedAt: 2,
      status: "ready",
      messages: [
        { id: "m1", role: "user", text: "Why?", createdAt: 1 },
        { id: "m2", role: "assistant", text: "Because.", createdAt: 2 },
      ],
      model: "codex:gpt-5.4",
      modelSettings: {
        reasoningEffort: "high",
        serviceTier: "fast",
      },
    };
    session.blocks = [
      { id: "u1", role: "user", text: "Explain this", btwThreads: [thread] },
    ];

    expect(sanitizeSessionForPersist(session).blocks[0]?.btwThreads).toEqual([
      thread,
    ]);
  });

  it("persists provider metrics recorded on a user turn", () => {
    const session = newSession("claude", "/tmp/project");
    session.blocks = [
      {
        id: "u1",
        role: "user",
        text: "remember this",
        turnMetrics: {
          inputTokens: 100,
          outputTokens: 20,
          cacheReadTokens: 80,
          cacheHitPercent: 40,
          costUsd: 0.0123,
        },
      },
    ];

    expect(sanitizeSessionForPersist(session).blocks[0]?.turnMetrics).toEqual({
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 80,
      cacheHitPercent: 40,
      costUsd: 0.0123,
    });
  });

  it("persists session usage totals and fingerprints cost-only updates", () => {
    const session = newSession("claude", "/tmp/project");
    session.blocks = [{ id: "u1", role: "user", text: "hello" }];
    expect(sanitizeSessionForPersist(session)).not.toHaveProperty(
      "usageTotals",
    );
    const before = persistFingerprint(session);
    session.usageTotals = {
      turns: 2,
      costTurns: 2,
      inputTokens: 100,
      outputTokens: 20,
      cacheReadTokens: 80,
      cacheWriteTokens: 10,
      costUsd: 0.0123,
    };
    expect(sanitizeSessionForPersist(session).usageTotals).toEqual(
      session.usageTotals,
    );
    expect(persistFingerprint(session)).not.toBe(before);
    expect(
      persistFingerprint({
        ...session,
        usageTotals: { ...session.usageTotals, costUsd: 0.02 },
      }),
    ).not.toBe(persistFingerprint(session));
  });

  it("round-trips merge target, code rewind and checkpoint turn id", () => {
    const session = newSession("claude", "/tmp/project");
    session.blocks = [
      { id: "u1", role: "user", text: "hi", checkpointTurnId: "turn-1" },
      { id: "a1", role: "assistant", text: "yo", checkpointTurnId: "turn-1" },
    ];
    session.mergeTarget = "main";
    session.codeRewind = {
      undoId: "abc-123",
      messageNumber: 2,
      files: 0,
      noteSent: true,
    };
    const before = persistFingerprint(newSession("claude", "/tmp/project"));
    expect(persistFingerprint(session)).not.toBe(before);
    const saved = sanitizeSessionForPersist(session);
    expect(saved.worktreeMeta).toEqual({
      mergeTarget: "main",
      codeRewind: session.codeRewind,
    });
    expect(saved.blocks[0].checkpointTurnId).toBe("turn-1");
    expect(saved.blocks[1].checkpointTurnId).toBeUndefined();
    const loaded = recordToSession(
      JSON.parse(JSON.stringify({ ...saved, createdAt: 1, updatedAt: 1 })),
    );
    expect(loaded.mergeTarget).toBe("main");
    expect(loaded.codeRewind).toEqual(session.codeRewind);
    expect(loaded.blocks[0].checkpointTurnId).toBe("turn-1");
    const plain = sanitizeSessionForPersist(newSession("claude", "/tmp/p"));
    expect(plain).not.toHaveProperty("worktreeMeta");
  });

  it("round-trips the list of earlier handoff links", () => {
    const session = newSession("claude", "/tmp/project");
    session.handedOffTo = { sessionId: "b", title: "B", reason: "switch", at: 2 };
    session.handedOffEarlier = [
      { sessionId: "a", title: "A", reason: "limit", at: 1 },
    ];
    const saved = sanitizeSessionForPersist(session);
    const loaded = recordToSession(
      JSON.parse(JSON.stringify({ ...saved, createdAt: 1, updatedAt: 1 })),
    );
    expect(loaded.handedOffTo).toEqual(session.handedOffTo);
    expect(loaded.handedOffEarlier).toEqual(session.handedOffEarlier);
    expect(persistFingerprint(session)).not.toBe(
      persistFingerprint({ ...session, handedOffEarlier: undefined }),
    );
  });

  it("keeps a started session's lead, brief and handback cards", () => {
    const handback = {
      workerId: "w-1",
      title: "Piece 1",
      branch: "feat/piece-1",
      checkName: "npm test",
      check: "passed",
      outcome: "done",
      at: 5,
    } as const;
    const session = Object.assign(newSession("claude", "/tmp/project"), {
      startedBy: "lead-1",
      brief: { goal: "Piece 1", check: "npm test" },
      blocks: [
        { id: "u1", role: "user", text: "hi" },
        { id: "h1", role: "system", text: "Handback", handback },
      ] as Block[],
    });
    const saved = sanitizeSessionForPersist(session);
    const loaded = recordToSession(
      JSON.parse(JSON.stringify({ ...saved, createdAt: 1, updatedAt: 1 })),
    );
    expect(loaded.startedBy).toBe("lead-1");
    expect(loaded.brief).toEqual({ goal: "Piece 1", check: "npm test" });
    expect(loaded.blocks[1].handback).toEqual(handback);
    const bad = recordToSession({
      ...JSON.parse(JSON.stringify(saved)),
      worktreeMeta: { startedBy: "a b", brief: { nope: 1 } },
      blocks: [{ id: "h1", role: "system", text: "x", handback: { workerId: "w" } }],
      createdAt: 1,
      updatedAt: 1,
    });
    expect(bad.startedBy).toBeUndefined();
    expect(bad.brief).toBeUndefined();
    expect(bad.blocks[0].handback).toBeUndefined();
  });

  it("slot 13: keeps a session's checklist and drops a bad one", () => {
    const checklist = {
      title: "Release",
      items: [
        { text: "One", done: true, by: "user" },
        { text: "Two", done: false, who: "you" },
        { text: "Three", done: false, group: "Ship", rank: 1 },
      ],
    };
    const session = Object.assign(newSession("claude", "/tmp/project"), {
      checklist,
    });
    const saved = sanitizeSessionForPersist(session);
    const loaded = recordToSession(
      JSON.parse(JSON.stringify({ ...saved, createdAt: 1, updatedAt: 1 })),
    );
    expect(loaded.checklist).toEqual(checklist);
    const bad = recordToSession({
      ...JSON.parse(JSON.stringify(saved)),
      worktreeMeta: { checklist: { items: [{ nope: 1 }] } },
      createdAt: 1,
      updatedAt: 1,
    });
    expect(bad.checklist).toBeUndefined();
    const odd = recordToSession({
      ...JSON.parse(JSON.stringify(saved)),
      worktreeMeta: {
        checklist: {
          items: [
            { text: "One", group: ` ${"g".repeat(200)}`, rank: -1 },
            { text: "Two", group: 3, rank: 1.5 },
            // A cut that would land inside an emoji drops the whole emoji.
            { text: "Three", group: `${"g".repeat(79)}🚀` },
            { text: "Four", group: `${"g".repeat(79)} yz` },
            // Nothing left once the half character is dropped: no heading.
            { text: "Five", group: "\ud83d" },
          ],
        },
      },
      createdAt: 1,
      updatedAt: 1,
    });
    expect(odd.checklist?.items).toEqual([
      { text: "One", done: false, group: "g".repeat(80) },
      { text: "Two", done: false },
      { text: "Three", done: false, group: "g".repeat(79) },
      { text: "Four", done: false, group: "g".repeat(79) },
      { text: "Five", done: false },
    ]);
  });

  it("drops invalid stored worktree meta and checkpoint ids", () => {
    const base = sanitizeSessionForPersist(
      Object.assign(newSession("claude", "/tmp/project"), {
        blocks: [{ id: "u1", role: "user", text: "hi" }] as Block[],
      }),
    );
    const load = (worktreeMeta: unknown, checkpointTurnId?: unknown) =>
      recordToSession({
        ...base,
        blocks: [{ ...base.blocks[0], checkpointTurnId }] as Block[],
        worktreeMeta,
        createdAt: 1,
        updatedAt: 1,
      } as never);
    for (const bad of ["", "--force", "a b", 5]) {
      expect(load({ mergeTarget: bad }).mergeTarget).toBeUndefined();
    }
    const good = { undoId: "ok-1", messageNumber: 1, files: 0 };
    for (const bad of [
      { ...good, undoId: "bad id" },
      { ...good, undoId: "x".repeat(65) },
      { ...good, messageNumber: 0 },
      { ...good, messageNumber: 1.5 },
      { ...good, files: -1 },
      { ...good, files: "2" },
      "nope",
    ]) {
      expect(load({ codeRewind: bad }).codeRewind).toBeUndefined();
    }
    expect(load({ codeRewind: good }).codeRewind).toEqual(good);
    expect(load(null, "bad id!").blocks[0].checkpointTurnId).toBeUndefined();
  });

  it.each([-1, NaN, Infinity, -Infinity, "0.1", null])(
    "drops invalid per-turn cost %s when saving",
    (costUsd) => {
      const session = newSession("claude", "/tmp/project");
      session.blocks = [
        {
          id: "u1",
          role: "user",
          text: "hello",
          turnMetrics: { inputTokens: 10, costUsd: costUsd as number },
        },
      ];
      expect(sanitizeSessionForPersist(session).blocks[0].turnMetrics).toEqual({
        inputTokens: 10,
      });
    },
  );

  it("persists a canonical GitHub work-item identity", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [{ id: "u1", role: "user", text: "fix PR #42" }];
    session.linkedWorkItem = {
      kind: "pr",
      repo: "openai/codex",
      number: 42,
      url: "https://example.com/not-trusted",
    };

    expect(sanitizeSessionForPersist(session).linkedWorkItem).toEqual({
      kind: "pr",
      repo: "openai/codex",
      number: 42,
      url: "https://github.com/openai/codex/pull/42",
    });
  });

  it("persists the automation that started a session", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [{ id: "u1", role: "user", text: "review PRs" }];
    session.automationId = "automation-1";
    expect(sanitizeSessionForPersist(session).automationId).toBe(
      "automation-1",
    );
  });

  it("omits a path-like provider session id so upsert can still snapshot git", () => {
    const session = newSession("pi", "/tmp/project");
    session.providerSessionId = "/Users/me/.pi/agent/sessions/abc.jsonl";
    session.blocks = [{ id: "u1", role: "user", text: "hey" }];

    expect(
      sanitizeSessionForPersist(session).providerSessionId,
    ).toBeUndefined();
  });

  it("keeps a UUID provider session id", () => {
    const session = newSession("pi", "/tmp/project");
    session.providerSessionId = "a1b2c3d4-e5f6-7890-abcd-ef1234567890";
    session.blocks = [{ id: "u1", role: "user", text: "hey" }];

    expect(sanitizeSessionForPersist(session).providerSessionId).toBe(
      "a1b2c3d4-e5f6-7890-abcd-ef1234567890",
    );
  });

  it("keeps a handoff divider and settles a preparing one", () => {
    const session = newSession("cursor", "/tmp/project");
    session.blocks = [
      { id: "u1", role: "user", text: "hey" },
      {
        id: "h1",
        role: "handoff",
        text: "",
        handoff: { from: "cursor", to: "claude", status: "preparing" },
      },
    ];
    const persisted = sanitizeSessionForPersist(session);
    expect(persisted.blocks[1]).toMatchObject({
      role: "handoff",
      handoff: { from: "cursor", to: "claude", status: "ready", pending: true },
    });
  });

  it("keeps valid interjection chrome only on system blocks", () => {
    const session = newSession("pi", "/tmp/project");
    session.blocks = [
      {
        id: "i1",
        role: "system",
        text: "Review the fallback.",
        interjection: { customType: " advisor ", severity: "blocker" },
      },
      {
        id: "a1",
        role: "assistant",
        text: "Not chrome",
        interjection: { customType: "advisor", severity: "nit" },
      },
    ];

    const persisted = sanitizeSessionForPersist(session);
    expect(persisted.blocks[0]).toMatchObject({
      role: "system",
      text: "Review the fallback.",
      interjection: { customType: "advisor", severity: "blocker" },
    });
    expect(persisted.blocks[1]?.interjection).toBeUndefined();
  });

  it("drops malformed interjection metadata without dropping its system row", () => {
    const session = newSession("pi", "/tmp/project");
    session.blocks = [
      {
        id: "i1",
        role: "system",
        text: "Still visible",
        interjection: {
          customType: " ",
          severity: "unknown",
        } as unknown as Block["interjection"],
      },
    ];

    expect(sanitizeSessionForPersist(session).blocks[0]).toEqual({
      id: "i1",
      role: "system",
      text: "Still visible",
    });
  });

  it("keeps a notice flag on system blocks and drops anything else", () => {
    const session = newSession("pi", "/tmp/project");
    session.blocks = [
      {
        id: "e1",
        role: "system",
        text: "Provider connection lost",
        notice: "error",
      },
      {
        id: "i1",
        role: "system",
        text: "Turn interrupted when MonoCode quit.",
        notice: "interrupt",
      },
      {
        id: "b1",
        role: "system",
        text: "Mystery",
        notice: "mystery" as Block["notice"],
      },
      {
        id: "a1",
        role: "assistant",
        text: "hi",
        notice: "error" as Block["notice"],
      },
    ];

    const persisted = sanitizeSessionForPersist(session).blocks;
    expect(persisted[0]?.notice).toBe("error");
    expect(persisted[1]?.notice).toBe("interrupt");
    expect(persisted[2]?.notice).toBeUndefined();
    expect(persisted[3]?.notice).toBeUndefined();
  });

  it("keeps a second-opinion card on the user turn", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [
      {
        id: "u1",
        role: "user",
        text: "Second opinion",
        secondOpinion: {
          from: "claude",
          to: "codex",
          request: "fix the footer",
          files: 2,
        },
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[0]).toMatchObject({
      role: "user",
      text: "Second opinion",
      secondOpinion: {
        from: "claude",
        to: "codex",
        request: "fix the footer",
        files: 2,
      },
    });
  });

  it("keeps a handoff card kind on the user turn", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [
      {
        id: "u1",
        role: "user",
        text: "Handoff",
        secondOpinion: {
          from: "claude",
          to: "codex",
          kind: "handoff",
        },
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[0]).toMatchObject({
      role: "user",
      text: "Handoff",
      secondOpinion: { from: "claude", to: "codex", kind: "handoff" },
    });
  });

  it("keeps a note card on the user turn without the note body", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [
      {
        id: "u1",
        role: "user",
        text: "hi",
        noteCard: {
          id: "n1",
          slug: "overview",
          title: "agent-os project overview",
          sourceCwd: "/tmp/project",
        },
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[0]).toEqual({
      id: "u1",
      role: "user",
      text: "hi",
      noteCard: {
        id: "n1",
        slug: "overview",
        title: "agent-os project overview",
        sourceCwd: "/tmp/project",
      },
    });
  });

  it("keeps edited and approved plan metadata", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [
      { id: "u1", role: "user", text: "plan this" },
      {
        id: "p1",
        role: "plan",
        text: "# Edited plan",
        plan: {
          key: "turn:1",
          status: "built",
          originalText: "# Original plan",
          approvedText: "# Edited plan",
          edited: true,
        },
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[1]).toMatchObject({
      role: "plan",
      text: "# Edited plan",
      plan: {
        key: "turn:1",
        status: "built",
        originalText: "# Original plan",
        approvedText: "# Edited plan",
        edited: true,
      },
    });
  });

  it("keeps structured task lists", () => {
    const session = newSession("codex", "/tmp/project");
    session.blocks = [
      { id: "u1", role: "user", text: "fix it" },
      {
        id: "tasks1",
        role: "tasks",
        text: "[x] Inspect\n[~] Implement",
        taskList: {
          key: "turn_1",
          explanation: "Inspection complete.",
          items: [
            { id: "1", text: "Inspect", status: "completed" },
            { id: "2", text: "Implement", status: "in_progress" },
          ],
        },
      },
    ];
    expect(sanitizeSessionForPersist(session).blocks[1]).toEqual(
      session.blocks[1],
    );
  });
});

describe("persistFingerprint", () => {
  const user: Block = { id: "u1", role: "user", text: "hi" };
  const answer: Block = { id: "a1", role: "assistant", text: "done" };

  // One base session: `newSession` mints a fresh id, and the id is part of the
  // fingerprint, so variants have to be spread off a single session.
  const base = (blocks: Block[] = [user, answer]): Session => ({
    ...newSession("codex", "/tmp/project"),
    blocks,
  });

  it("is stable while nothing changes", () => {
    const session = base();
    expect(persistFingerprint(session)).toBe(persistFingerprint(session));
  });

  it("matches a copy holding the same blocks", () => {
    const session = base();
    expect(persistFingerprint({ ...session })).toBe(
      persistFingerprint(session),
    );
  });

  it("changes when an automation origin is stamped", () => {
    const before = base();
    expect(
      persistFingerprint({ ...before, automationId: "automation-1" }),
    ).not.toBe(persistFingerprint(before));
  });

  it("changes when a block in the middle is replaced", () => {
    const tool: Block = {
      id: "t1",
      role: "tool",
      text: "run",
      tool: { status: "running" },
    };
    const before = base([user, tool, answer]);
    const after = {
      ...before,
      blocks: [user, { ...tool, tool: { status: "completed" } }, answer],
    };
    expect(persistFingerprint(after)).not.toBe(persistFingerprint(before));
  });

  it("changes when an approval is decided", () => {
    const approval: Block = {
      id: "p1",
      role: "approval",
      text: "allow?",
      approval: { requestId: 1 },
    };
    const before = base([user, approval]);
    const after = {
      ...before,
      blocks: [
        user,
        { ...approval, approval: { requestId: 1, decided: "allow" as const } },
      ],
    };
    expect(persistFingerprint(after)).not.toBe(persistFingerprint(before));
  });

  it("changes when a block is appended", () => {
    const before = base([user]);
    expect(persistFingerprint({ ...before, blocks: [user, answer] })).not.toBe(
      persistFingerprint(before),
    );
  });

  it("changes when a persisted field changes", () => {
    const before = base();
    expect(persistFingerprint({ ...before, title: "Renamed" })).not.toBe(
      persistFingerprint(before),
    );
  });

  it("ignores state that is never written", () => {
    const before = base();
    expect(persistFingerprint({ ...before, busy: true })).toBe(
      persistFingerprint(before),
    );
  });

  it("treats a path-like provider session id as absent", () => {
    const session = base();
    expect(
      persistFingerprint({
        ...session,
        providerSessionId: "/Users/me/.pi/agent/sessions/abc.jsonl",
      }),
    ).toBe(persistFingerprint(session));
  });

  it("matches persist for a zero context window", () => {
    const session = base();
    expect(
      persistFingerprint({ ...session, context: { used: 10, window: 0 } }),
    ).toBe(persistFingerprint({ ...session, context: { used: 10 } }));
  });
});
it("saves the exact CI context alongside the compact user message", () => {
  const context =
    "Checked commit: abc123\n\nRun tests failed at src/app.test.ts:42\nExpected 2, received 1";
  const session = appendUser(
    newSession("codex", "/tmp/project"),
    "Fix 1 failed CI check for acme/web PR #42.",
    [],
    { ciContext: context },
  );
  const saved = JSON.parse(JSON.stringify(sanitizeSessionForPersist(session)));
  expect(saved.blocks[0]).toMatchObject({
    role: "user",
    text: "Fix 1 failed CI check for acme/web PR #42.",
    ciContext: context,
  });
});

describe("a queue read back after a restart", () => {
  const reload = (status: Session["queueStatus"], age = 0) => {
    const session = newSession("cursor", "/tmp/project");
    session.queuedMessages = [{ id: "q", text: "Then run the tests", attachments: [] }];
    session.queueStatus = status;
    const saved = sanitizeSessionForPersist(session);
    return recordToSession(
      JSON.parse(JSON.stringify({ ...saved, createdAt: 1, updatedAt: Date.now() - age })),
    );
  };

  it("keeps going when nothing paused it", () => {
    expect(reload("active").queueStatus).toBe("active");
    expect(reload(undefined).queueStatus).toBe("active");
    expect(reload("resuming").queueStatus).toBe("active");
  });

  it("stays paused when it was paused before the quit", () => {
    expect(reload("paused").queueStatus).toBe("paused");
  });

  it("waits for Resume when nobody touched the chat for over a day", () => {
    expect(reload("active", STALE_QUEUE_MS + 1_000).queueStatus).toBe("paused");
    expect(reload("active", STALE_QUEUE_MS - 60_000).queueStatus).toBe("active");
  });

  it("waits for Resume when its head was on its way to the agent at the quit", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    try {
      const session = newSession("claude", "/tmp/project");
      session.queuedMessages = [{ id: "q", text: "Then run the tests", attachments: [] }];
      session.queueStatus = "active";
      const saved = JSON.parse(
        JSON.stringify({ ...sanitizeSessionForPersist(session), createdAt: 1, updatedAt: Date.now() }),
      );
      expect(recordToSession(saved).queueStatus).toBe("active");
      markSteering(session.id, "q");
      expect(recordToSession(saved).queueStatus).toBe("paused");
      // A mark for a message that has since left the queue means nothing.
      markSteering(session.id, "gone");
      expect(recordToSession(saved).queueStatus).toBe("active");
      clearSteering(session.id);
      expect(recordToSession(saved).queueStatus).toBe("active");
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

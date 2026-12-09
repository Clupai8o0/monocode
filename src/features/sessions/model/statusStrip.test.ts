// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";
import { savePowerMode } from "../../power/model/powerMode";
import type { ProviderRateLimits } from "../../providers/model/rateLimits";
import { newSession, type Block } from "./session";
import { parseAnsi } from "./ansi";
import {
  artifactLabel,
  artifactLinks,
  buildStatusInput,
  parseStatusData,
  useSessionStatus,
  type SessionStatus,
  type StatusSession,
} from "./statusStrip";

const invoke = vi.hoisted(() => vi.fn(async () => null as string | null));
vi.mock("@tauri-apps/api/core", async (load) => ({
  ...(await load<typeof import("@tauri-apps/api/core")>()),
  invoke,
}));

afterEach(() => {
  savePowerMode("follow");
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  invoke.mockReset();
  invoke.mockResolvedValue(null);
});

describe("parseAnsi", () => {
  it("keeps plain text as one run", () => {
    expect(parseAnsi("opus · high")).toEqual([
      { text: "opus · high", style: {} },
    ]);
  });

  it("reads truecolour, 256-colour, basic, bold and reset", () => {
    expect(
      parseAnsi(
        "\x1b[38;2;10;20;30mA\x1b[1;48;5;196mB\x1b[0m C\x1b[31mD\x1b[39mE",
      ),
    ).toEqual([
      { text: "A", style: { color: "rgb(10,20,30)" } },
      {
        text: "B",
        style: {
          color: "rgb(10,20,30)",
          bold: true,
          background: "rgb(255,0,0)",
        },
      },
      { text: " C", style: {} },
      { text: "D", style: { color: "#e06c75" } },
      { text: "E", style: {} },
    ]);
  });

  it("drops hyperlinks, cursor codes and stray control characters", () => {
    expect(
      parseAnsi("\x1b]8;;https://x.y\x07link\x1b]8;;\x07\x1b[2K ok\x07"),
    ).toEqual([{ text: "link ok", style: {} }]);
  });

  it("ignores malformed extended colours", () => {
    expect(parseAnsi("\x1b[38;2;999;0;0mX")).toEqual([
      { text: "X", style: {} },
    ]);
  });
});

describe("buildStatusInput", () => {
  const session = {
    id: "s1",
    cwd: "/repo",
    worktreeCwd: "/repo-wt",
    providerSessionId: "abc-123",
    modelSettings: { effort: "high" },
    context: { used: 50_000, window: 200_000 },
  };

  it("matches the shape Claude Code pipes to a status line", () => {
    const limits = {
      session: {
        usedPercent: 42,
        windowMinutes: 300,
        resetsAt: 1_800_000_000_000,
      },
      weekly: { usedPercent: 7, windowMinutes: 10080, resetsAt: null },
    } as ProviderRateLimits;
    expect(
      buildStatusInput(
        session,
        { id: "claude-opus-5-5", name: "Opus 5.5" },
        limits,
      ),
    ).toEqual({
      hook_event_name: "Status",
      session_id: "abc-123",
      cwd: "/repo-wt",
      workspace: { current_dir: "/repo-wt", project_dir: "/repo" },
      model: { id: "claude-opus-5-5", display_name: "Opus 5.5" },
      effort: { level: "high" },
      context_window: {
        context_window_size: 200_000,
        used_percentage: 25,
        current_usage: { input_tokens: 50_000 },
      },
      rate_limits: {
        five_hour: { used_percentage: 42, resets_at: 1_800_000_000 },
        seven_day: { used_percentage: 7 },
      },
    });
  });

  it("leaves out what the session does not know yet", () => {
    const input = buildStatusInput(
      { id: "s1", cwd: "/repo", modelSettings: {} },
      { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
    );
    expect(Object.keys(input).sort()).toEqual([
      "cwd",
      "hook_event_name",
      "model",
      "workspace",
    ]);
  });
});

describe("artifactLinks and artifactLabel", () => {
  const blocks = [
    {
      id: "1",
      role: "assistant",
      text: "See https://claude.ai/artifact/aaaa1111bbbb",
    },
    {
      id: "2",
      role: "tool",
      text: "Artifact",
      tool: {
        detail: "published https://claude.ai/code/artifact/cccc-2222",
        preview: {
          kind: "shell",
          output: "again https://claude.ai/artifact/aaaa1111bbbb",
        },
      },
    },
    {
      id: "3",
      role: "assistant",
      text: "not https://claude.ai/chat/xyz or https://evil.com/artifact/x",
    },
  ] as Block[];

  it("finds claude.ai artifact links, newest first, once each", () => {
    expect(artifactLinks(blocks)).toEqual([
      "https://claude.ai/code/artifact/cccc-2222",
      "https://claude.ai/artifact/aaaa1111bbbb",
    ]);
  });

  it("labels a link by its id's start", () => {
    expect(artifactLabel("https://claude.ai/artifact/aaaa1111bbbb")).toBe(
      "aaaa1111",
    );
    expect(artifactLabel("https://claude.ai/artifact/short")).toBe("short");
  });
});

describe("parseStatusData", () => {
  it("reads the composer layout's JSON", () => {
    expect(parseStatusData('{"account": "main", "compactions": 2}\n')).toEqual({
      account: "main",
      compactions: 2,
    });
  });

  it("returns null for an older script's ANSI line or broken JSON", () => {
    expect(parseStatusData("\x1b[1m main \x1b[0m │ opus")).toBeNull();
    expect(parseStatusData("{not json")).toBeNull();
    expect(parseStatusData("[1, 2]")).toBeNull();
  });

  it("reads the auto-compact threshold", () => {
    expect(
      parseStatusData('{"compactions": 0, "compact_at": 250000}')?.compactAt,
    ).toBe(250_000);
    expect(
      parseStatusData('{"compactions": 0, "compact_at": null}'),
    ).toEqual({ compactions: 0 });
  });

  it("drops bad counts and a blank account", () => {
    expect(parseStatusData('{"account": " ", "compactions": "3"}')).toEqual({
      compactions: 0,
    });
  });
});

describe("useSessionStatus", () => {
  async function mountProbe(
    initialSession: StatusSession | undefined,
    visible = true,
  ) {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const container = document.createElement("div");
    const root = createRoot(container);
    let latest: SessionStatus | null = null;
    function Probe({
      session,
      isVisible,
    }: {
      session: StatusSession | undefined;
      isVisible: boolean;
    }) {
      latest = useSessionStatus(session, isVisible);
      return null;
    }
    const render = async (
      session: StatusSession | undefined,
      isVisible = visible,
    ) => {
      await act(async () =>
        root.render(createElement(Probe, { session, isVisible })),
      );
    };
    await render(initialSession, visible);
    return {
      status: () => latest,
      rerender: render,
      unmount: () => act(() => root.unmount()),
    };
  }

  it("runs statusline_run for Claude sessions and parses JSON data", async () => {
    savePowerMode("never");
    invoke.mockResolvedValue('{"compactions": 2}');
    const session = newSession("claude", "/repo");
    session.worktreeCwd = "/repo-wt";
    const probe = await mountProbe(session, true);
    try {
      expect(invoke).toHaveBeenCalledTimes(1);
      const [command, payload] = invoke.mock.calls[0] as unknown as [
        string,
        { cwd: string; input: string; accountId: string | null },
      ];
      expect(command).toBe("statusline_run");
      expect(payload.cwd).toBe("/repo-wt");
      expect(payload.accountId).toBeNull();
      expect(JSON.parse(payload.input)).toMatchObject({
        hook_event_name: "Status",
        cwd: "/repo-wt",
        layout: "composer",
      });
      expect(probe.status()).toMatchObject({
        data: { compactions: 2 },
        line: '{"compactions": 2}',
        links: [],
      });
    } finally {
      probe.unmount();
    }
  });

  it("refreshes with the selected account when only the account changes", async () => {
    savePowerMode("never");
    const session = newSession("claude", "/repo");
    session.providerAccountId = "account-one";
    const probe = await mountProbe(session, true);
    try {
      expect(invoke).toHaveBeenCalledWith(
        "statusline_run",
        expect.objectContaining({ cwd: "/repo", accountId: "account-one" }),
      );
      invoke.mockClear();
      await probe.rerender({ ...session, providerAccountId: "account-two" });
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(invoke).toHaveBeenCalledWith(
        "statusline_run",
        expect.objectContaining({ accountId: "account-two" }),
      );
    } finally {
      probe.unmount();
    }
  });

  it("hides the previous account's status when account refresh is paused", async () => {
    savePowerMode("never");
    invoke.mockResolvedValue('{"account":"one","compactions":2}');
    const session = newSession("claude", "/repo");
    session.providerAccountId = "account-one";
    const probe = await mountProbe(session, true);
    try {
      expect(probe.status()?.data?.account).toBe("one");
      await probe.rerender({ ...session, providerAccountId: "account-two" }, false);
      expect(invoke).toHaveBeenCalledTimes(1);
      expect(probe.status()).toMatchObject({ data: null, line: null });
    } finally {
      probe.unmount();
    }
  });

  it("gives non-Claude sessions artifact links without calling statusline_run", async () => {
    savePowerMode("never");
    const cursor = newSession("cursor", "/repo");
    cursor.blocks = [
      {
        id: "a",
        role: "assistant",
        text: "https://claude.ai/artifact/cursor-review",
      },
    ];
    const probe = await mountProbe(cursor, true);
    try {
      expect(probe.status()).toMatchObject({
        data: null,
        line: null,
        links: ["https://claude.ai/artifact/cursor-review"],
      });
      expect(probe.status()?.limits).toBeUndefined();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      probe.unmount();
    }
  });

  it("gives Codex artifact links and cached limits without calling statusline_run", async () => {
    savePowerMode("never");
    const codex = newSession("codex", "/repo");
    codex.blocks = [
      {
        id: "a",
        role: "assistant",
        text: "https://claude.ai/artifact/sidebar-review",
      },
    ];
    const probe = await mountProbe(codex, true);
    try {
      expect(probe.status()).toMatchObject({
        data: null,
        line: null,
        links: ["https://claude.ai/artifact/sidebar-review"],
        limits: { provider: "codex" },
      });
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      probe.unmount();
    }
  });

  it("does not call statusline_run when power saving is on or not visible", async () => {
    savePowerMode("always");
    const session = newSession("claude", "/repo");
    const probe = await mountProbe(session, true);
    try {
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      probe.unmount();
    }

    savePowerMode("never");
    const hidden = await mountProbe(session, false);
    try {
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      hidden.unmount();
    }

    vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    const tabHidden = await mountProbe(session, true);
    try {
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      tabHidden.unmount();
    }
  });

  it("drops stale statusline_run responses", async () => {
    savePowerMode("never");
    let resolveFirst!: (value: string | null) => void;
    let resolveSecond!: (value: string | null) => void;
    invoke
      .mockImplementationOnce(
        () => new Promise<string | null>((r) => (resolveFirst = r)),
      )
      .mockImplementationOnce(
        () => new Promise<string | null>((r) => (resolveSecond = r)),
      );
    const session = newSession("claude", "/repo");
    const probe = await mountProbe(session, true);
    try {
      await probe.rerender({ ...session, busy: true }, true);
      await act(async () => {
        resolveSecond('{"compactions": 3}');
      });
      expect(probe.status()?.data?.compactions).toBe(3);
      await act(async () => {
        resolveFirst('{"compactions": 1}');
      });
      expect(probe.status()?.data?.compactions).toBe(3);
    } finally {
      probe.unmount();
    }
  });

  it("returns null when session is absent", async () => {
    const probe = await mountProbe(undefined, true);
    try {
      expect(probe.status()).toBeNull();
      expect(invoke).not.toHaveBeenCalled();
    } finally {
      probe.unmount();
    }
  });
});

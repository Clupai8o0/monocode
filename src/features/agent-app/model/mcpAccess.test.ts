import { describe, expect, it } from "vitest";
import {
  EMPTY_OPERATOR_POLICY,
  type OperatorPolicy,
} from "./operatorPolicy";
import {
  isMcpSource,
  mcpCeiling,
  mcpConfig,
  mcpSource,
  mcpWallDenial,
  resolveMcpCall,
  type McpCaller,
} from "./mcpAccess";

const caller = (over: Partial<McpCaller> = {}): McpCaller => ({
  id: "c1",
  name: "codex",
  level: "supervised",
  projects: ["/work/repo", "/work/other"],
  ...over,
});

const policy = (over: Partial<OperatorPolicy> = {}): OperatorPolicy => ({
  ...EMPTY_OPERATOR_POLICY,
  ...over,
});

const same = async (path: string) => path;

describe("resolveMcpCall", () => {
  it("pins a call to a project on its list and takes project out of the input", () => {
    const call = resolveMcpCall(caller(), "sessions.send", {
      project: "/work/repo",
      sessionId: "s1",
      prompt: "hi",
    });
    expect(call.cwd).toBe("/work/repo");
    expect(call.input).toEqual({ sessionId: "s1", prompt: "hi" });
    expect(call.runtimeMode).toBe("supervised");
  });

  it("accepts a unique project name", () => {
    expect(resolveMcpCall(caller(), "sessions.list", { project: "other" }).cwd).toBe(
      "/work/other",
    );
  });

  it("refuses a project off its list, none, or an ambiguous name", () => {
    expect(() =>
      resolveMcpCall(caller(), "sessions.list", { project: "/secret" }),
    ).toThrow("can't use /secret");
    expect(() => resolveMcpCall(caller(), "sessions.list", {})).toThrow(
      "Name a project",
    );
    expect(() =>
      resolveMcpCall(caller({ projects: ["/a/repo", "/b/repo"] }), "sessions.list", {
        project: "repo",
      }),
    ).toThrow("can't use repo");
  });

  it("refuses actions above the level and anything not exposed", () => {
    expect(() =>
      resolveMcpCall(caller({ level: "read" }), "sessions.send", {
        project: "/work/repo",
      }),
    ).toThrow("not allowed");
    expect(() =>
      resolveMcpCall(caller({ level: "full" }), "sessions.delete", {
        project: "/work/repo",
      }),
    ).toThrow("not allowed");
    expect(
      resolveMcpCall(caller({ level: "full" }), "sessions.stop", {
        project: "/work/repo",
      }).runtimeMode,
    ).toBe("full-access");
  });
});

describe("mcpWallDenial", () => {
  it("lets a personal-only client reach its personal projects", async () => {
    expect(
      await mcpWallDenial(policy(), caller(), "/work/repo", same),
    ).toBeNull();
  });

  it("refuses a client that mixes a client project with a personal one, both ways", async () => {
    const walled = policy({ clientFolders: ["/work/client"] });
    const mixed = caller({ projects: ["/work/repo", "/work/client/acme"] });
    expect(
      await mcpWallDenial(walled, mixed, "/work/client/acme", same),
    ).toMatch("client project");
    expect(await mcpWallDenial(walled, mixed, "/work/repo", same)).toMatch(
      "client project",
    );
  });

  it("lets a client reach its one client project", async () => {
    const walled = policy({ clientFolders: ["/work/client"] });
    expect(
      await mcpWallDenial(
        walled,
        caller({ projects: ["/work/client/acme"] }),
        "/work/client/acme",
        same,
      ),
    ).toBeNull();
  });

  it("sees a client project through a symlink", async () => {
    const walled = policy({ clientFolders: ["/real/client"] });
    const canonical = async (path: string) =>
      path.replace("/link", "/real/client");
    expect(
      await mcpWallDenial(
        walled,
        caller({ projects: ["/work/repo", "/link/acme"] }),
        "/work/repo",
        canonical,
      ),
    ).toMatch("client project");
  });

  it("refuses a project whose Operator switch is off", async () => {
    const off = policy({
      projects: { "/work/repo": { operator: false } },
    } as Partial<OperatorPolicy>);
    expect(await mcpWallDenial(off, caller(), "/work/repo", same)).toMatch(
      "Operator is off",
    );
  });

  it("finds an off switch saved under a symlinked path", async () => {
    const off = policy({
      projects: { "/tmp/repo": { operator: false } },
    } as Partial<OperatorPolicy>);
    const canonical = async (path: string) =>
      path.replace(/^\/tmp\//, "/private/tmp/");
    expect(
      await mcpWallDenial(
        off,
        caller({ projects: ["/private/tmp/repo"] }),
        "/private/tmp/repo",
        canonical,
      ),
    ).toMatch("Operator is off");
  });
});

describe("resolveMcpCall fields", () => {
  it("refuses a field the tool does not declare", () => {
    const full = caller({ level: "full" });
    expect(() =>
      resolveMcpCall(full, "sessions.start", {
        project: "/work/repo",
        prompt: "hi",
        role: "lead",
      }),
    ).toThrow("Unknown argument role");
  });
});

describe("mcpCeiling", () => {
  it("lets a supervised client act only on supervised sessions", () => {
    const source = mcpSource(caller(), "/work/repo", "supervised");
    expect(isMcpSource(source.id)).toBe(true);
    expect(() => mcpCeiling(source, "full-access")).toThrow("full-access");
    expect(() => mcpCeiling(source, "auto")).toThrow();
    expect(() => mcpCeiling(source, "supervised")).not.toThrow();
  });

  it("lets a full client act on any session and ignores normal sessions", () => {
    const full = mcpSource(caller({ level: "full" }), "/work/repo", "full-access");
    expect(() => mcpCeiling(full, "full-access")).not.toThrow();
    expect(() =>
      mcpCeiling({ id: "regular", runtimeMode: "supervised" }, "full-access"),
    ).not.toThrow();
  });
});

describe("mcpConfig", () => {
  it("builds JSON and TOML that carry the command and env", () => {
    const config = mcpConfig({
      token: "mcm_abc",
      command: "/Applications/MonoCode.app/Contents/MacOS/monocode",
      endpointFile: "/data/mcp-endpoint",
    });
    expect(JSON.parse(config.json).mcpServers.monocode.args).toEqual(["mcp"]);
    expect(config.toml).toContain("[mcp_servers.monocode]");
    expect(config.toml).toContain("MONOCODE_MCP_TOKEN");
  });
});
